//go:build integration

package repository

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Wei-Shaw/sub2api/internal/config"
	"github.com/Wei-Shaw/sub2api/internal/handler"
	"github.com/Wei-Shaw/sub2api/internal/pkg/openai_compat"
	"github.com/Wei-Shaw/sub2api/internal/server/middleware"
	"github.com/Wei-Shaw/sub2api/internal/service"
	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"
)

type openAISettlementSQLBarrier struct {
	service.UsageBillingRepository
	entered chan struct{}
	release <-chan struct{}
	calls   atomic.Int64
}

func (b *openAISettlementSQLBarrier) Apply(ctx context.Context, cmd *service.UsageBillingCommand) (*service.UsageBillingApplyResult, error) {
	if b.calls.Add(1) == 1 {
		close(b.entered)
	}
	select {
	case <-b.release:
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	return b.UsageBillingRepository.Apply(ctx, cmd)
}

type openAISettlementUpstream struct {
	service.HTTPUpstream
	cancel          context.CancelFunc
	id              string
	calls           int
	multipleChoices bool
}

func (u *openAISettlementUpstream) Do(req *http.Request, _ string, _ int64, _ int) (*http.Response, error) {
	u.calls++
	contentType := "application/json"
	var body io.Reader
	switch req.URL.Path {
	case "/v1/chat/completions":
		if u.multipleChoices {
			p, err := io.ReadAll(req.Body)
			if err != nil {
				return nil, err
			}
			if gjson.GetBytes(p, "n").Int() != 2 {
				return nil, fmt.Errorf("native Chat request did not keep n=2")
			}
			const usage = `{"prompt_tokens":11,"completion_tokens":9,"total_tokens":20}`
			if gjson.GetBytes(p, "stream").Bool() {
				contentType = "text/event-stream"
				body = strings.NewReader(`data: {"id":"chatcmpl_oa04","model":"gpt-5.4","choices":[{"index":0,"delta":{"content":"one"},"finish_reason":"stop"}]}` + "\n\n" +
					`data: {"id":"chatcmpl_oa04","choices":[{"index":1,"delta":{"content":"two"},"finish_reason":"stop"}]}` + "\n\n" +
					`data: {"choices":[],"usage":` + usage + "}\n\ndata: [DONE]\n\n")
			} else {
				body = strings.NewReader(`{"id":"chatcmpl_oa04","object":"chat.completion","model":"gpt-5.4","choices":[{"index":0,"message":{"role":"assistant","content":"one"},"finish_reason":"stop"},{"index":1,"message":{"role":"assistant","content":"two"},"finish_reason":"stop"}],"usage":` + usage + "}")
			}
			break
		}
		contentType = "text/event-stream"
		body = strings.NewReader("data: {\"id\":\"chatcmpl_oa05\",\"model\":\"gpt-5.4\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"hi\"}}]}\n\n" +
			"data: {\"choices\":[],\"usage\":{\"prompt_tokens\":11,\"completion_tokens\":4,\"total_tokens\":15}}\n\n" +
			"data: [DONE]\n\n")
		if u.cancel != nil {
			body = &openAISettlementDisconnectReader{Reader: body, cancel: u.cancel}
		}
	case "/v1/responses":
		const completed = `{"id":"resp_oa05","object":"response","model":"gpt-5.4","status":"completed","output":[{"type":"message","role":"assistant","content":[{"type":"output_text","text":"hi"}]}],"usage":{"input_tokens":11,"output_tokens":4,"total_tokens":15}}`
		p, err := io.ReadAll(req.Body)
		if err != nil {
			return nil, err
		}
		if gjson.GetBytes(p, "stream").Bool() {
			contentType = "text/event-stream"
			body = strings.NewReader(`data: {"type":"response.created","response":{"id":"resp_oa05","model":"gpt-5.4","status":"in_progress"}}` + "\n\n" +
				`data: {"type":"response.output_text.delta","delta":"hi","output_index":0,"content_index":0}` + "\n\n" +
				`data: {"type":"response.completed","response":` + completed + "}\n\n")
		} else {
			body = strings.NewReader(completed)
		}
	default:
		return nil, fmt.Errorf("unexpected upstream path: %s", req.URL.Path)
	}
	h := make(http.Header)
	h.Set("Content-Type", contentType)
	h.Set("X-Request-Id", u.id)
	return &http.Response{StatusCode: http.StatusOK, Header: h, Body: io.NopCloser(body)}, nil
}

type openAISettlementDisconnectReader struct {
	io.Reader
	cancel context.CancelFunc
	once   sync.Once
}

func (r *openAISettlementDisconnectReader) Read(p []byte) (int, error) {
	// Already generated upstream usage remains readable after the
	// downstream disconnect, as in the route-level cancellation fixture.
	r.once.Do(r.cancel)
	return r.Reader.Read(p)
}

func TestOpenAIGatewaySettlementWithPostgresAndRedis(t *testing.T) {
	gin.SetMode(gin.TestMode)
	for _, tc := range []struct {
		name, policy                      string
		subscription, disconnect, stopped bool
		multipleChoices, nonStreaming     bool
	}{
		{name: "chat_balance_drop_slow_write", policy: config.UsageRecordOverflowPolicyDrop},
		{name: "responses_subscription_sample", policy: config.UsageRecordOverflowPolicySample, subscription: true},
		{name: "chat_disconnect_with_received_usage", policy: config.UsageRecordOverflowPolicyDrop, disconnect: true},
		{name: "chat_after_pool_stop", policy: config.UsageRecordOverflowPolicyDrop, stopped: true},
		{name: "chat_two_choices_sse", policy: config.UsageRecordOverflowPolicyDrop, multipleChoices: true},
		{name: "chat_two_choices_json", policy: config.UsageRecordOverflowPolicyDrop, multipleChoices: true, nonStreaming: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := t.Context()
			client := testEntClient(t)
			user := mustCreateUser(t, client, &service.User{Balance: 10, Concurrency: 1})
			group := &service.Group{Name: "oa05-" + uuid.NewString(), Platform: service.PlatformOpenAI, RateMultiplier: 1}
			if tc.subscription {
				group.SubscriptionType = service.SubscriptionTypeSubscription
			}
			mustCreateGroup(t, client, group)
			var activeSub *service.UserSubscription
			if tc.subscription {
				activeSub = mustCreateSubscription(t, client, &service.UserSubscription{UserID: user.ID, GroupID: group.ID})
			}
			key := mustCreateApiKey(t, client, &service.APIKey{Key: "sk-oa05-fixture-" + uuid.NewString(), UserID: user.ID, GroupID: &group.ID, Quota: 10})
			account := mustCreateAccount(t, client, &service.Account{
				Name: group.Name, Platform: group.Platform, Type: service.AccountTypeAPIKey, Concurrency: 1,
				Credentials: map[string]any{"api_key": "fixture-upstream-key", "base_url": "http://127.0.0.1"},
				Extra:       map[string]any{openai_compat.ExtraKeyResponsesSupported: tc.subscription},
			})
			mustBindAccountToGroup(t, client, account.ID, group.ID, 1)

			cfg := &config.Config{RunMode: config.RunModeStandard}
			cfg.Gateway.MaxBodySize = 1 << 20
			cfg.Gateway.TextMaxBodySize = 1 << 20
			cfg.Security.URLAllowlist.AllowInsecureHTTP = true
			cfg.Security.URLAllowlist.AllowPrivateHosts = true
			cfg.Billing.InflightReservation.Enabled = true
			userRepo, groupRepo := NewUserRepository(client, integrationDB), NewGroupRepository(client, integrationDB)
			keyRepo, subRepo := NewAPIKeyRepository(client, integrationDB), NewUserSubscriptionRepository(client)
			keys := service.NewAPIKeyService(keyRepo, userRepo, groupRepo, subRepo, nil, nil, cfg)
			billing := service.NewBillingCacheService(NewBillingCache(integrationRedis), userRepo, subRepo, keyRepo, nil, nil, cfg, nil)
			defer billing.Stop()
			subs := service.NewSubscriptionService(groupRepo, subRepo, billing, client, cfg)
			defer subs.Stop()
			slots := NewConcurrencyCache(integrationRedis, 1, 60)
			concurrency := service.NewConcurrencyService(slots)
			pool := service.NewUsageRecordWorkerPoolWithOptions(service.UsageRecordWorkerPoolOptions{
				WorkerCount: 1, QueueSize: 1, TaskTimeout: 5 * time.Second,
				OverflowPolicy: tc.policy, OverflowSamplePercent: 1,
			})
			defer pool.Stop()
			if tc.stopped {
				pool.Stop()
			} else {
				started, unblock := make(chan struct{}), make(chan struct{})
				defer close(unblock)
				require.Equal(t, service.UsageRecordSubmitModeEnqueued, pool.Submit(func(context.Context) {
					close(started)
					<-unblock
				}))
				select {
				case <-started:
				case <-time.After(5 * time.Second):
					t.Fatal("usage worker did not start")
				}
				require.Equal(t, service.UsageRecordSubmitModeEnqueued, pool.Submit(func(context.Context) {}))
				require.EqualValues(t, 1, pool.Stats().WaitingTasks)
			}

			reqCtx, cancel := context.WithCancel(ctx)
			defer cancel()
			upstream := &openAISettlementUpstream{id: "oa05-" + uuid.NewString(), multipleChoices: tc.multipleChoices}
			if tc.disconnect {
				upstream.cancel = cancel
			}
			allowSQL := make(chan struct{})
			allowOnce := sync.OnceFunc(func() { close(allowSQL) })
			defer allowOnce()
			store := &openAISettlementSQLBarrier{UsageBillingRepository: NewUsageBillingRepository(client, integrationDB), entered: make(chan struct{}), release: allowSQL}
			billingService := service.NewBillingService(cfg, nil)
			gateway := service.NewOpenAIGatewayService(NewAccountRepository(client, integrationDB, nil), NewUsageLogRepository(client, integrationDB), store,
				userRepo, subRepo, nil, NewGatewayCache(integrationRedis), cfg, nil, concurrency,
				billingService, nil, billing, upstream, &service.DeferredService{}, nil, nil, nil, nil, nil, nil, nil)
			h := handler.NewOpenAIGatewayHandler(gateway, concurrency, billing, keys, pool, nil, nil, nil, cfg)
			router := gin.New()
			router.Use(gin.HandlerFunc(middleware.NewAPIKeyAuthMiddleware(keys, subs, cfg)))
			router.POST("/v1/chat/completions", h.ChatCompletions)
			router.POST("/v1/responses", h.Responses)
			path, body := "/v1/chat/completions", `{"model":"gpt-5.4","messages":[{"role":"user","content":"hi"}],"max_completion_tokens":16,"stream":true}`
			if tc.subscription {
				path, body = "/v1/responses", `{"model":"gpt-5.4","input":"hi","max_output_tokens":16}`
			} else if tc.multipleChoices {
				body = fmt.Sprintf(`{"model":"gpt-5.4","messages":[{"role":"user","content":"hi"}],"max_completion_tokens":16,"n":2,"stream":%t}`, !tc.nonStreaming)
			}
			req := httptest.NewRequestWithContext(reqCtx, http.MethodPost, path, strings.NewReader(body))
			req.Header.Set("Authorization", "Bearer "+key.Key)
			req.Header.Set("Content-Type", "application/json")
			w := httptest.NewRecorder()
			done := make(chan struct{})
			go func() {
				defer close(done)
				router.ServeHTTP(w, req)
			}()
			defer func() {
				allowOnce()
				cancel()
				select {
				case <-done:
				case <-time.After(5 * time.Second):
					t.Error("request goroutine did not finish during cleanup")
				}
			}()
			select {
			case <-store.entered:
			case <-done:
				t.Fatalf("request completed before settling: %d %s", w.Code, w.Body.String())
			case <-time.After(5 * time.Second):
				t.Fatal("settlement did not reach SQL")
			}
			zkey, hkey := billingInflightKeys(user.ID)
			heldSince := time.Now()
			if !tc.subscription && !tc.disconnect && !tc.stopped {
				accountSlots, err := slots.GetAccountConcurrency(ctx, account.ID)
				require.NoError(t, err)
				require.Zero(t, accountSlots, "slow settlement must not hold the upstream account slot")
				userSlots, err := slots.GetUserConcurrency(ctx, user.ID)
				require.NoError(t, err)
				require.Equal(t, 1, userSlots, "current inline settlement still holds the user slot")
				reserved, err := integrationRedis.ZCard(ctx, zkey).Result()
				require.NoError(t, err)
				require.EqualValues(t, 1, reserved, "reservation must survive until billing finishes")
				if tc.multipleChoices {
					amounts, err := integrationRedis.HVals(ctx, hkey).Result()
					require.NoError(t, err)
					require.Len(t, amounts, 1)
					amount, err := strconv.ParseFloat(amounts[0], 64)
					require.NoError(t, err)
					pricing, err := billingService.GetModelPricing("gpt-5.4")
					require.NoError(t, err)
					want := float64(len(body)/4)*pricing.InputPricePerToken + 2*16*pricing.OutputPricePerToken
					require.InDelta(t, want, amount, 1e-12, "reserve two outputs, not two prompts")
				} else {
					// A small controlled stall, not a production latency benchmark.
					time.Sleep(30 * time.Millisecond)
				}
			}
			allowOnce()
			select {
			case <-done:
			case <-time.After(5 * time.Second):
				t.Fatal("request did not return after SQL released")
			}
			t.Logf("controlled SQL gate plus handler completion: %s", time.Since(heldSince))
			require.Equal(t, 1, upstream.calls, "settlement pressure must not replay upstream generation")
			require.EqualValues(t, 1, store.calls.Load(), "required task must not be both queued and run inline")
			if tc.disconnect {
				require.ErrorIs(t, reqCtx.Err(), context.Canceled)
			} else {
				require.Equal(t, http.StatusOK, w.Code, w.Body.String())
			}
			if !tc.stopped {
				require.EqualValues(t, 1, pool.Stats().SyncFallbackTasks)
				require.Zero(t, pool.Stats().DroppedQueueFull)
				require.EqualValues(t, 1, pool.Stats().WaitingTasks)
			}

			var count, input, output int
			var cost float64
			require.EventuallyWithT(t, func(collect *assert.CollectT) {
				err := integrationDB.QueryRowContext(ctx, `SELECT COUNT(*), COALESCE(SUM(input_tokens), 0), COALESCE(SUM(output_tokens), 0), COALESCE(SUM(actual_cost), 0) FROM usage_logs WHERE api_key_id = $1`, key.ID).Scan(&count, &input, &output, &cost)
				assert.NoError(collect, err)
				assert.Equal(collect, 1, count)
			}, 3*time.Second, 10*time.Millisecond)
			require.Equal(t, 11, input)
			if tc.multipleChoices {
				require.Equal(t, 9, output)
				pricing, err := billingService.GetModelPricing("gpt-5.4")
				require.NoError(t, err)
				require.InDelta(t, 11*pricing.InputPricePerToken+9*pricing.OutputPricePerToken, cost, 1e-10, "final billing uses aggregate usage, not n times aggregate usage")
				if tc.nonStreaming {
					require.Len(t, gjson.Get(w.Body.String(), "choices").Array(), 2)
				} else {
					require.Contains(t, w.Body.String(), `"index":0`)
					require.Contains(t, w.Body.String(), `"index":1`)
					require.Equal(t, 1, strings.Count(w.Body.String(), "data: [DONE]"))
				}
			} else {
				require.Equal(t, 4, output)
			}
			require.Positive(t, cost)
			require.NoError(t, integrationDB.QueryRowContext(ctx, `SELECT COUNT(*) FROM usage_billing_dedup WHERE api_key_id = $1`, key.ID).Scan(&count))
			require.Equal(t, 1, count)
			var balance, charge float64
			require.NoError(t, integrationDB.QueryRowContext(ctx, `SELECT balance FROM users WHERE id = $1`, user.ID).Scan(&balance))
			if activeSub != nil {
				require.NoError(t, integrationDB.QueryRowContext(ctx, `SELECT daily_usage_usd FROM user_subscriptions WHERE id = $1`, activeSub.ID).Scan(&charge))
				require.EqualValues(t, 10, balance, "subscription usage must not debit the wallet")
			} else {
				charge = 10 - balance
			}
			require.InDelta(t, cost, charge, 1e-8)
			var keyCharge float64
			require.NoError(t, integrationDB.QueryRowContext(ctx, `SELECT quota_used FROM api_keys WHERE id = $1`, key.ID).Scan(&keyCharge))
			require.InDelta(t, cost, keyCharge, 1e-8)
			require.EventuallyWithT(t, func(collect *assert.CollectT) {
				reserved, err := integrationRedis.Exists(ctx, zkey, hkey).Result()
				assert.NoError(collect, err)
				assert.Zero(collect, reserved)
				userSlots, err := slots.GetUserConcurrency(ctx, user.ID)
				assert.NoError(collect, err)
				assert.Zero(collect, userSlots)
				accountSlots, err := slots.GetAccountConcurrency(ctx, account.ID)
				assert.NoError(collect, err)
				assert.Zero(collect, accountSlots)
			}, 3*time.Second, 10*time.Millisecond)
		})
	}
}
