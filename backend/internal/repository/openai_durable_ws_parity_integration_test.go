//go:build integration

package repository

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/Wei-Shaw/sub2api/internal/config"
	"github.com/Wei-Shaw/sub2api/internal/service"
	coderws "github.com/coder/websocket"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"
)

func configureOATestWebSocket(cfg *config.Config) {
	ws := &cfg.Gateway.OpenAIWS
	ws.Enabled = true
	ws.APIKeyEnabled = true
	ws.ResponsesWebsocketsV2 = true
	ws.ModeRouterV2Enabled = true
	ws.DialTimeoutSeconds = 3
	ws.ReadTimeoutSeconds = 3
	ws.WriteTimeoutSeconds = 3
}

func TestOpenAIDurableWebSocketTurnsKeepSessionHold(t *testing.T) {
	for _, mode := range []string{service.OpenAIWSIngressModeCtxPool, service.OpenAIWSIngressModePassthrough} {
		t.Run(mode, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
			defer cancel()
			seen := make(chan []byte, 2)
			upstreamErr := make(chan error, 1)
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				conn, err := coderws.Accept(w, r, nil)
				if err != nil {
					upstreamErr <- err
					return
				}
				defer conn.CloseNow()
				for i := 1; i <= 2; i++ {
					_, payload, err := conn.Read(ctx)
					if err != nil {
						upstreamErr <- err
						return
					}
					seen <- payload
					completed := fmt.Sprintf(`{"type":"response.completed","response":{"id":"resp_oa05_turn_%d","model":"gpt-5.4","status":"completed","usage":{"input_tokens":11,"output_tokens":%d}}}`, i, i+3)
					if err := conn.Write(ctx, coderws.MessageText, []byte(completed)); err != nil {
						upstreamErr <- err
						return
					}
				}
				upstreamErr <- nil
				_, _, _ = conn.Read(ctx) // keep the upstream open through the client-side hold checks
			}))
			t.Cleanup(upstream.Close)
			f := newOAReceiptHTTPFixture(t, config.OpenAISettlementEnabled, oaResponsesPath, false, integrationRedis, func(f *oaReceiptHTTPFixture) {
				configureOATestWebSocket(f.cfg)
				f.account.Credentials["base_url"] = upstream.URL
				f.account.Extra["openai_apikey_responses_websockets_v2_enabled"] = true
				f.account.Extra["openai_apikey_responses_websockets_v2_mode"] = mode
				require.NoError(t, testEntClient(t).Account.UpdateOneID(f.account.ID).SetCredentials(f.account.Credentials).SetExtra(f.account.Extra).Exec(ctx))
			})
			staged := make(chan service.OpenAISettlementEvent, 2)
			f.store.afterStage = func(_ context.Context, e service.OpenAISettlementEvent) error { staged <- e; return nil }
			closed := make(chan struct{})
			gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				defer close(closed)
				f.router.ServeHTTP(w, r)
			}))
			t.Cleanup(gateway.Close)
			conn, _, err := coderws.Dial(ctx, "ws"+strings.TrimPrefix(gateway.URL, "http")+oaResponsesPath, &coderws.DialOptions{HTTPHeader: http.Header{"Authorization": {"Bearer " + f.key.Key}}})
			require.NoError(t, err)
			defer conn.CloseNow()
			zkey, _ := billingInflightKeys(f.user.ID)
			var oldID string
			var holdIDs []string
			for i := 1; i <= 2; i++ {
				payload := fmt.Sprintf(`{"type":"response.create","model":"gpt-5.4","input":[{"role":"user","content":"turn %d"}],"max_output_tokens":16}`, i)
				require.NoError(t, conn.Write(ctx, coderws.MessageText, []byte(payload)))
				_, response, err := conn.Read(ctx)
				require.NoError(t, err)
				require.Equal(t, fmt.Sprintf("resp_oa05_turn_%d", i), gjson.GetBytes(response, "response.id").String(), string(response))
				select {
				case sent := <-seen:
					require.Contains(t, string(sent), fmt.Sprintf("turn %d", i))
				case <-ctx.Done():
					t.Fatal(ctx.Err())
				}
				var receipt service.OpenAISettlementEvent
				select {
				case receipt = <-staged:
				case <-ctx.Done():
					t.Fatal("WebSocket turn was not staged")
				}
				require.NotEqual(t, oldID, receipt.Command.RequestID)
				oldID = receipt.Command.RequestID
				require.Empty(t, receipt.BalanceHoldID, "a turn receipt must not transfer ownership of the session hold")
				require.EventuallyWithT(t, func(c *assert.CollectT) {
					var done bool
					assert.NoError(c, integrationDB.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM usage_logs WHERE request_id=$1) AND NOT EXISTS(SELECT 1 FROM openai_settlement_outbox WHERE event_id=$1)`, receipt.Command.RequestID).Scan(&done))
					assert.True(c, done)
				}, 3*time.Second, 5*time.Millisecond)
				f.assertLedger(t, i, true)
				ids, err := integrationRedis.ZRange(ctx, zkey, 0, -1).Result()
				require.NoError(t, err)
				require.Len(t, ids, 1, "settlement must not release an active session's hold")
				if i == 1 {
					holdIDs = ids
				} else {
					require.Equal(t, holdIDs, ids)
				}
			}
			require.NoError(t, <-upstreamErr)
			require.NoError(t, conn.Close(coderws.StatusNormalClosure, ""))
			select {
			case <-closed:
			case <-ctx.Done():
				t.Fatal("gateway did not end the session")
			}
			holds, err := integrationRedis.ZCard(ctx, zkey).Result()
			require.NoError(t, err)
			require.Zero(t, holds)
			require.Zero(t, f.upstream.calls, "no HTTP fallback or generation replay")
		})
	}
}

func TestOpenAIDurableSettlementSameAccountLedgerParity(t *testing.T) {
	ctx := t.Context()
	f := newOAReceiptHTTPFixture(t, config.OpenAISettlementOff, oaChatPath, false, integrationRedis, func(f *oaReceiptHTTPFixture) {
		require.False(t, f.cfg.Database.UserPlatformQuotaFlusherEnabled)
		require.NoError(t, testEntClient(t).APIKey.UpdateOneID(f.key.ID).SetRateLimit5h(10).SetRateLimit1d(10).SetRateLimit7d(10).Exec(ctx))
		_, err := integrationDB.ExecContext(ctx, `INSERT INTO user_platform_quotas (user_id,platform,daily_limit_usd,weekly_limit_usd,monthly_limit_usd,created_at,updated_at) VALUES ($1,$2,10,10,10,NOW(),NOW())`, f.user.ID, service.PlatformOpenAI)
		require.NoError(t, err)
	})
	type ledger struct {
		balance, quota, key5h, key1d, key7d, platformDay, platformWeek, platformMonth, totalLog float64
		logs, dedup, durableLogs, prompt, completion                                            int
	}
	read := func() ledger {
		t.Helper()
		var l ledger
		require.NoError(t, integrationDB.QueryRowContext(ctx, `SELECT u.balance,k.quota_used,k.usage_5h,k.usage_1d,k.usage_7d,p.daily_usage_usd,p.weekly_usage_usd,p.monthly_usage_usd FROM users u JOIN api_keys k ON k.user_id=u.id JOIN user_platform_quotas p ON p.user_id=u.id AND p.platform=$2 WHERE k.id=$1`, f.key.ID, service.PlatformOpenAI).
			Scan(&l.balance, &l.quota, &l.key5h, &l.key1d, &l.key7d, &l.platformDay, &l.platformWeek, &l.platformMonth))
		require.NoError(t, integrationDB.QueryRowContext(ctx, `SELECT COUNT(*),COUNT(*) FILTER (WHERE request_id LIKE 'oa:%'),COALESCE(SUM(actual_cost),0),COALESCE(SUM(input_tokens),0),COALESCE(SUM(output_tokens),0) FROM usage_logs WHERE api_key_id=$1`, f.key.ID).
			Scan(&l.logs, &l.durableLogs, &l.totalLog, &l.prompt, &l.completion))
		require.NoError(t, integrationDB.QueryRowContext(ctx, `SELECT COUNT(*) FROM usage_billing_dedup WHERE api_key_id=$1`, f.key.ID).Scan(&l.dedup))
		return l
	}
	initial := read()
	w := httptest.NewRecorder()
	f.request(ctx, oaChatPath, oaChatBody, "legacy", w)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	// Wait for the legacy writer before switching, with the flusher disabled.
	require.EventuallyWithT(t, func(c *assert.CollectT) {
		var count int
		assert.NoError(c, integrationDB.QueryRowContext(ctx, `SELECT COUNT(*) FROM usage_logs WHERE api_key_id=$1`, f.key.ID).Scan(&count))
		assert.Equal(c, 1, count)
	}, 5*time.Second, 5*time.Millisecond)
	f.assertLedger(t, 1, false)
	legacy := read()

	cfg := *f.cfg
	cfg.Billing.OpenAISettlementMode = config.OpenAISettlementEnabled
	billing := f.newBilling(&cfg, integrationRedis)
	t.Cleanup(billing.Stop)
	gateway := f.newGateway(&cfg, billing, f.store)
	t.Cleanup(gateway.CloseOpenAIWSPool)
	f.router = f.newRouter(&cfg, billing, gateway)
	f.upstream.id += "-second"
	w = httptest.NewRecorder()
	f.request(ctx, oaChatPath, oaChatBody, "durable", w)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	final := read()
	require.Equal(t, 2, final.logs)
	require.Equal(t, 2, final.dedup)
	require.Equal(t, 1, final.durableLogs)
	require.Equal(t, 22, final.prompt)
	require.Equal(t, 8, final.completion)
	require.Positive(t, legacy.totalLog)
	for name, values := range map[string][3]float64{
		"balance": {-initial.balance, -legacy.balance, -final.balance}, "key quota": {initial.quota, legacy.quota, final.quota},
		"5h": {initial.key5h, legacy.key5h, final.key5h}, "1d": {initial.key1d, legacy.key1d, final.key1d}, "7d": {initial.key7d, legacy.key7d, final.key7d},
		"platform day": {initial.platformDay, legacy.platformDay, final.platformDay}, "platform week": {initial.platformWeek, legacy.platformWeek, final.platformWeek}, "platform month": {initial.platformMonth, legacy.platformMonth, final.platformMonth},
		"usage cost": {initial.totalLog, legacy.totalLog, final.totalLog},
	} {
		require.InDelta(t, legacy.totalLog, values[1]-values[0], 1e-8, "legacy %s delta", name)
		require.InDelta(t, legacy.totalLog, values[2]-values[1], 1e-8, "durable %s delta", name)
	}
	f.assertLedger(t, 2, false)
	require.Equal(t, 2, f.upstream.calls)
}
