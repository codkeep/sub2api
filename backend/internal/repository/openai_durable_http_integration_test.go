//go:build integration

package repository

import (
	"context"
	"database/sql"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/Wei-Shaw/sub2api/internal/config"
	"github.com/Wei-Shaw/sub2api/internal/handler"
	"github.com/Wei-Shaw/sub2api/internal/pkg/openai_compat"
	"github.com/Wei-Shaw/sub2api/internal/server/middleware"
	"github.com/Wei-Shaw/sub2api/internal/service"
	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/redis/go-redis/v9"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

const (
	oaChatPath      = "/v1/chat/completions"
	oaResponsesPath = "/v1/responses"
	oaMessagesPath  = "/v1/messages"
	oaChatBody      = `{"model":"gpt-5.4","messages":[{"role":"user","content":"hi"}],"max_completion_tokens":16,"stream":true}`
	oaResponsesBody = `{"model":"gpt-5.4","input":"hi","max_output_tokens":16}`
	oaMessagesBody  = `{"model":"gpt-5.4","messages":[{"role":"user","content":"hi"}],"max_tokens":16}`
)

type oaReceiptStore struct {
	service.UsageBillingRepository
	service.OpenAISettlementRepository
	afterStage func(context.Context, service.OpenAISettlementEvent) error
	afterApply func(*service.OpenAISettlementWork)
	finish     func(context.Context, string) error
}

func (s *oaReceiptStore) StageOpenAISettlement(ctx context.Context, e service.OpenAISettlementEvent) error {
	if err := s.OpenAISettlementRepository.StageOpenAISettlement(ctx, e); err != nil {
		return err
	}
	if s.afterStage != nil {
		return s.afterStage(ctx, e)
	}
	return nil
}

func (s *oaReceiptStore) ApplyOpenAISettlement(ctx context.Context, id string) (*service.OpenAISettlementWork, error) {
	work, err := s.OpenAISettlementRepository.ApplyOpenAISettlement(ctx, id)
	if err == nil && work != nil && s.afterApply != nil {
		s.afterApply(work)
	}
	return work, err
}

func (s *oaReceiptStore) FinishOpenAISettlement(ctx context.Context, id string) error {
	if s.finish != nil {
		return s.finish(ctx, id)
	}
	return s.OpenAISettlementRepository.FinishOpenAISettlement(ctx, id)
}

type oaReceiptHTTPFixture struct {
	cfg               *config.Config
	user              *service.User
	group             *service.Group
	key               *service.APIKey
	account           *service.Account
	sub               *service.UserSubscription
	keys              *service.APIKeyService
	store             *oaReceiptStore
	upstream          *openAISettlementUpstream
	httpTransport     service.HTTPUpstream
	billing           *service.BillingCacheService
	router            *gin.Engine
	compositeResolver *service.CompositeRouteResolver
	newGateway        func(*config.Config, *service.BillingCacheService, service.UsageBillingRepository) *service.OpenAIGatewayService
	newBilling        func(*config.Config, *redis.Client) *service.BillingCacheService
	newRouter         func(*config.Config, *service.BillingCacheService, *service.OpenAIGatewayService) *gin.Engine
}

func newOAReceiptHTTPFixture(t *testing.T, mode, path string, subscription bool, billingRedis *redis.Client, configure ...func(*oaReceiptHTTPFixture)) *oaReceiptHTTPFixture {
	t.Helper()
	gin.SetMode(gin.TestMode)
	client := testEntClient(t)
	f := &oaReceiptHTTPFixture{}
	f.user = mustCreateUser(t, client, &service.User{Balance: 10, Concurrency: 1})
	f.group = &service.Group{Name: "oa05-durable-" + uuid.NewString(), Platform: service.PlatformOpenAI, RateMultiplier: 1}
	if subscription {
		f.group.SubscriptionType = service.SubscriptionTypeSubscription
	}
	mustCreateGroup(t, client, f.group)
	if path == oaMessagesPath {
		require.NoError(t, client.Group.UpdateOneID(f.group.ID).SetAllowMessagesDispatch(true).Exec(t.Context()))
	}
	if subscription {
		f.sub = mustCreateSubscription(t, client, &service.UserSubscription{UserID: f.user.ID, GroupID: f.group.ID})
	}
	f.key = mustCreateApiKey(t, client, &service.APIKey{Key: "sk-oa05-durable-fixture-" + uuid.NewString(), UserID: f.user.ID, GroupID: &f.group.ID, Quota: 10})
	f.account = mustCreateAccount(t, client, &service.Account{
		Name: f.group.Name, Platform: f.group.Platform, Type: service.AccountTypeAPIKey, Concurrency: 1,
		Credentials: map[string]any{"api_key": "fixture-upstream-key", "base_url": "http://127.0.0.1"},
		Extra:       map[string]any{openai_compat.ExtraKeyResponsesSupported: path != oaChatPath},
	})
	mustBindAccountToGroup(t, client, f.account.ID, f.group.ID, 1)

	f.cfg = &config.Config{RunMode: config.RunModeStandard}
	f.cfg.Gateway.MaxBodySize = 1 << 20
	f.cfg.Gateway.TextMaxBodySize = 1 << 20
	f.cfg.Security.URLAllowlist.AllowInsecureHTTP = true
	f.cfg.Security.URLAllowlist.AllowPrivateHosts = true
	f.cfg.Billing.InflightReservation.Enabled = true
	f.cfg.Billing.OpenAISettlementMode = mode
	for _, fn := range configure {
		fn(f)
	}
	userRepo, groupRepo := NewUserRepository(client, integrationDB), NewGroupRepository(client, integrationDB)
	keyRepo, subRepo := NewAPIKeyRepository(client, integrationDB), NewUserSubscriptionRepository(client)
	platformRepo := NewUserPlatformQuotaServiceAdapter(NewUserPlatformQuotaRepository(client))
	f.keys = service.NewAPIKeyService(keyRepo, userRepo, groupRepo, subRepo, nil, nil, f.cfg)
	f.newBilling = func(cfg *config.Config, rdb *redis.Client) *service.BillingCacheService {
		return service.NewBillingCacheService(NewBillingCache(rdb), userRepo, subRepo, keyRepo, nil, nil, cfg, platformRepo)
	}
	f.billing = f.newBilling(f.cfg, billingRedis)
	t.Cleanup(f.billing.Stop)
	subs := service.NewSubscriptionService(groupRepo, subRepo, f.billing, client, f.cfg)
	t.Cleanup(subs.Stop)
	concurrency := service.NewConcurrencyService(NewConcurrencyCache(integrationRedis, 1, 60))
	pool := service.NewUsageRecordWorkerPoolWithOptions(service.UsageRecordWorkerPoolOptions{WorkerCount: 1, QueueSize: 4, TaskTimeout: 5 * time.Second, OverflowPolicy: config.UsageRecordOverflowPolicyDrop})
	t.Cleanup(pool.Stop)
	f.upstream = &openAISettlementUpstream{id: "oa05-durable-" + uuid.NewString()}
	if f.httpTransport == nil {
		f.httpTransport = f.upstream
	}
	store := NewUsageBillingRepository(client, integrationDB)
	f.store = &oaReceiptStore{UsageBillingRepository: store, OpenAISettlementRepository: store.(service.OpenAISettlementRepository)}
	f.newGateway = func(cfg *config.Config, billing *service.BillingCacheService, store service.UsageBillingRepository) *service.OpenAIGatewayService {
		return service.NewOpenAIGatewayService(NewAccountRepository(client, integrationDB, nil), NewUsageLogRepository(client, integrationDB), store,
			userRepo, subRepo, nil, NewGatewayCache(integrationRedis), cfg, nil, concurrency, service.NewBillingService(cfg, nil), nil, billing, f.httpTransport, &service.DeferredService{}, nil, nil, nil, nil, nil, nil, platformRepo)
	}
	gateway := f.newGateway(f.cfg, f.billing, f.store)
	t.Cleanup(gateway.CloseOpenAIWSPool)
	f.newRouter = func(cfg *config.Config, billing *service.BillingCacheService, gateway *service.OpenAIGatewayService) *gin.Engine {
		h := handler.NewOpenAIGatewayHandler(gateway, concurrency, billing, f.keys, pool, nil, nil, nil, cfg)
		if f.compositeResolver != nil {
			h = handler.ProvideOpenAIGatewayHandler(gateway, nil, concurrency, billing, f.keys, pool, nil, nil, nil, nil, cfg, nil, f.compositeResolver)
		}
		r := gin.New()
		r.Use(middleware.ClientRequestID(), gin.HandlerFunc(middleware.NewAPIKeyAuthMiddleware(f.keys, subs, cfg)))
		r.POST(oaChatPath, h.ChatCompletions)
		r.POST(oaResponsesPath, h.Responses)
		r.GET(oaResponsesPath, h.ResponsesWebSocket)
		r.POST(oaMessagesPath, h.Messages)
		return r
	}
	f.router = f.newRouter(f.cfg, f.billing, gateway)
	return f
}

func (f *oaReceiptHTTPFixture) request(ctx context.Context, path, body, requestID string, w http.ResponseWriter) {
	req := httptest.NewRequestWithContext(ctx, http.MethodPost, path, strings.NewReader(body))
	req.Header.Set("Authorization", "Bearer "+f.key.Key)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Client-Request-ID", requestID)
	f.router.ServeHTTP(w, req)
}

func (f *oaReceiptHTTPFixture) drain(t *testing.T) {
	t.Helper()
	cfg := *f.cfg
	cfg.Billing.OpenAISettlementMode = config.OpenAISettlementDrain
	billing := f.newBilling(&cfg, integrationRedis)
	t.Cleanup(billing.Stop)
	// Use a new gateway/cache and the real repository, not the fault wrapper.
	gateway := f.newGateway(&cfg, billing, f.store.OpenAISettlementRepository.(service.UsageBillingRepository))
	t.Cleanup(gateway.CloseOpenAIWSPool)
	gateway.StartOpenAISettlementRecovery(f.keys)
}

func (f *oaReceiptHTTPFixture) assertLedger(t *testing.T, count int, durableOnly bool) {
	t.Helper()
	ctx := t.Context()
	var logged, ledger, matched int
	var cost float64
	require.NoError(t, integrationDB.QueryRowContext(ctx, `SELECT COUNT(*),COUNT(*) FILTER (WHERE request_id LIKE 'oa:%'),COALESCE(SUM(actual_cost),0) FROM usage_logs WHERE api_key_id=$1`, f.key.ID).Scan(&logged, &matched, &cost))
	require.Equal(t, count, logged)
	if durableOnly {
		require.Equal(t, count, matched)
	}
	if count > 0 {
		require.Positive(t, cost)
	}
	require.NoError(t, integrationDB.QueryRowContext(ctx, `SELECT COUNT(*) FROM usage_billing_dedup WHERE api_key_id=$1`, f.key.ID).Scan(&ledger))
	require.Equal(t, count, ledger)
	var balance, keyCharge float64
	require.NoError(t, integrationDB.QueryRowContext(ctx, `SELECT balance FROM users WHERE id=$1`, f.user.ID).Scan(&balance))
	require.NoError(t, integrationDB.QueryRowContext(ctx, `SELECT quota_used FROM api_keys WHERE id=$1`, f.key.ID).Scan(&keyCharge))
	require.InDelta(t, cost, keyCharge, 1e-8)
	if f.sub != nil {
		var subCharge float64
		require.NoError(t, integrationDB.QueryRowContext(ctx, `SELECT daily_usage_usd FROM user_subscriptions WHERE id=$1`, f.sub.ID).Scan(&subCharge))
		require.InDelta(t, cost, subCharge, 1e-8)
		require.EqualValues(t, 10, balance)
	} else {
		require.InDelta(t, cost, 10-balance, 1e-8)
	}
}

func TestOpenAIDurableHTTPEntryWithPostgresAndRedis(t *testing.T) {
	for _, tc := range []struct {
		path, body string
		sub        bool
	}{
		{oaChatPath, oaChatBody, false}, {oaResponsesPath, oaResponsesBody, true}, {oaMessagesPath, oaMessagesBody, false},
	} {
		t.Run(tc.path, func(t *testing.T) {
			f := newOAReceiptHTTPFixture(t, config.OpenAISettlementEnabled, tc.path, tc.sub, integrationRedis)
			var receipts []service.OpenAISettlementEvent
			f.store.afterStage = func(_ context.Context, e service.OpenAISettlementEvent) error {
				receipts = append(receipts, e)
				return nil
			}
			// Client intentionally reuses the same label; both generations are billed.
			for range 2 {
				w := httptest.NewRecorder()
				f.request(t.Context(), tc.path, tc.body, "same-client-label", w)
				require.Equal(t, http.StatusOK, w.Code, w.Body.String())
				require.Contains(t, w.Body.String(), "hi")
			}
			require.Equal(t, 2, f.upstream.calls)
			require.Len(t, receipts, 2)
			require.NotEqual(t, receipts[0].Command.RequestID, receipts[1].Command.RequestID)
			for _, e := range receipts {
				if tc.sub {
					require.Empty(t, e.BalanceHoldID)
				} else {
					require.NotEmpty(t, e.BalanceHoldID)
				}
				require.EventuallyWithT(t, func(c *assert.CollectT) {
					var remaining int
					assert.NoError(c, integrationDB.QueryRowContext(t.Context(), `SELECT COUNT(*) FROM openai_settlement_outbox WHERE event_id=$1`, e.Command.RequestID).Scan(&remaining))
					assert.Zero(c, remaining)
				}, 3*time.Second, 5*time.Millisecond)
			}
			f.assertLedger(t, 2, true)
		})
	}
}

func TestOpenAIDurableHTTPDeleteCommitReplyLost(t *testing.T) {
	ctx := t.Context()
	f := newOAReceiptHTTPFixture(t, config.OpenAISettlementEnabled, oaChatPath, false, integrationRedis)
	var deletedID string
	f.store.finish = func(ctx context.Context, id string) error {
		if err := f.store.OpenAISettlementRepository.FinishOpenAISettlement(ctx, id); err != nil {
			return err
		}
		deletedID = id
		return io.ErrUnexpectedEOF // PostgreSQL committed DELETE; the gateway lost its reply
	}
	w := httptest.NewRecorder()
	f.request(ctx, oaChatPath, oaChatBody, "lost-delete-ack-fixture", w)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	require.Contains(t, w.Body.String(), "[DONE]")
	require.NotEmpty(t, deletedID)
	zkey, hkey := billingInflightKeys(f.user.ID)
	require.Zero(t, integrationRedis.ZCard(ctx, zkey).Val())
	require.Zero(t, integrationRedis.HLen(ctx, hkey).Val())
	var receipts int
	checkAccount := func() {
		t.Helper()
		require.NoError(t, integrationDB.QueryRowContext(ctx, `SELECT COUNT(*) FROM openai_settlement_outbox WHERE event_id=$1`, deletedID).Scan(&receipts))
		require.Zero(t, receipts)
		f.assertLedger(t, 1, true)
		require.Equal(t, 1, f.upstream.calls)
	}
	checkAccount()
	// Deleting and claiming the same receipt again (e.g. on a retry) is a no-op.
	require.NoError(t, f.store.OpenAISettlementRepository.FinishOpenAISettlement(ctx, deletedID))
	work, err := f.store.OpenAISettlementRepository.ApplyOpenAISettlement(ctx, deletedID)
	require.NoError(t, err)
	require.Nil(t, work)
	checkAccount()
}

func TestOpenAIDurableHTTPRecoveryWithPostgresAndRedis(t *testing.T) {
	for _, fault := range []string{"lost_receipt_ack", "recovery_claims_before_inline", "redis_unavailable_after_commit"} {
		t.Run(fault, func(t *testing.T) {
			ctx := t.Context()
			options := *integrationRedis.Options()
			billingRedis := redis.NewClient(&options)
			t.Cleanup(func() { _ = billingRedis.Close() })
			f := newOAReceiptHTTPFixture(t, config.OpenAISettlementEnabled, oaChatPath, false, billingRedis)
			var event service.OpenAISettlementEvent
			var rowLock *sql.Tx
			f.store.afterStage = func(_ context.Context, e service.OpenAISettlementEvent) error {
				event = e
				switch fault {
				case "lost_receipt_ack":
					return io.ErrUnexpectedEOF // injected after the actual INSERT commits
				case "recovery_claims_before_inline":
					var err error
					rowLock, err = integrationDB.BeginTx(ctx, nil)
					if err != nil {
						return err
					}
					t.Cleanup(func() { _ = rowLock.Rollback() })
					var got string
					return rowLock.QueryRowContext(ctx, `SELECT event_id FROM openai_settlement_outbox WHERE event_id=$1 FOR UPDATE`, e.Command.RequestID).Scan(&got)
				}
				return nil
			}
			if fault == "redis_unavailable_after_commit" {
				f.store.afterApply = func(_ *service.OpenAISettlementWork) { require.NoError(t, billingRedis.Close()) }
			}
			// Models a stale Redis value from another instance, possibly one whose
			// read preceded COMMIT. Admission in enabled/drain must ignore it.
			require.NoError(t, NewBillingCache(integrationRedis).SetUserBalance(ctx, f.user.ID, 999))
			w := httptest.NewRecorder()
			f.request(ctx, oaChatPath, oaChatBody, "fault-fixture", w)
			require.Equal(t, http.StatusOK, w.Code, w.Body.String())
			require.Contains(t, w.Body.String(), "[DONE]")
			require.NotEmpty(t, event.BalanceHoldID)
			zkey, _ := billingInflightKeys(f.user.ID)
			require.EqualValues(t, 1, integrationRedis.ZCard(ctx, zkey).Val(), "handler must not release a receipt's hold")
			var applied bool
			require.NoError(t, integrationDB.QueryRowContext(ctx, `SELECT applied_at IS NOT NULL FROM openai_settlement_outbox WHERE event_id=$1`, event.Command.RequestID).Scan(&applied))
			require.Equal(t, fault == "redis_unavailable_after_commit", applied)
			if applied {
				f.assertLedger(t, 1, true)
			} else {
				f.assertLedger(t, 0, true)
			}
			if rowLock != nil {
				require.NoError(t, rowLock.Rollback())
			}
			if applied {
				forceOpenAISettlementDue(t, event.Command.RequestID)
			}
			f.drain(t)
			require.EventuallyWithT(t, func(c *assert.CollectT) {
				var count int
				assert.NoError(c, integrationDB.QueryRowContext(ctx, `SELECT COUNT(*) FROM openai_settlement_outbox WHERE event_id=$1`, event.Command.RequestID).Scan(&count))
				assert.Zero(c, count)
				assert.Zero(c, integrationRedis.ZCard(ctx, zkey).Val())
			}, 5*time.Second, 20*time.Millisecond)
			f.assertLedger(t, 1, true)
			require.Equal(t, 1, f.upstream.calls)
			// Refill stale Redis even AFTER reconciliation; the new mode must not
			// need a perfectly ordered DEL on every other replica to stay correct.
			require.NoError(t, NewBillingCache(integrationRedis).SetUserBalance(ctx, f.user.ID, 999))
			balance, err := f.billing.GetUserBalance(ctx, f.user.ID)
			require.NoError(t, err)
			require.InDelta(t, 10-event.Command.BalanceCost, balance, 1e-8)
		})
	}
}

type oaSettlementTimeRecorder struct {
	*httptest.ResponseRecorder
	first, last time.Time
}

func (w *oaSettlementTimeRecorder) Write(p []byte) (int, error) {
	w.recordWrite(len(p))
	return w.ResponseRecorder.Write(p)
}

func (w *oaSettlementTimeRecorder) WriteString(s string) (int, error) {
	w.recordWrite(len(s))
	return w.ResponseRecorder.WriteString(s)
}

func (w *oaSettlementTimeRecorder) recordWrite(n int) {
	if n == 0 {
		return
	}
	w.last = time.Now()
	if w.first.IsZero() {
		w.first = w.last
	}
}

// The A/B harness issues one request at a time and does not run a recovery
// worker. Time the real repository calls without instrumenting production.
type oaSettlementTimingStore struct {
	service.OpenAISettlementRepository
	stageStart, stageEnd   time.Time
	applyStart, applyEnd   time.Time
	finishStart, finishEnd time.Time
}

func (s *oaSettlementTimingStore) StageOpenAISettlement(ctx context.Context, event service.OpenAISettlementEvent) error {
	s.stageStart = time.Now()
	err := s.OpenAISettlementRepository.StageOpenAISettlement(ctx, event)
	s.stageEnd = time.Now()
	return err
}

func (s *oaSettlementTimingStore) ApplyOpenAISettlement(ctx context.Context, id string) (*service.OpenAISettlementWork, error) {
	s.applyStart = time.Now()
	work, err := s.OpenAISettlementRepository.ApplyOpenAISettlement(ctx, id)
	s.applyEnd = time.Now()
	return work, err
}

func (s *oaSettlementTimingStore) FinishOpenAISettlement(ctx context.Context, id string) error {
	s.finishStart = time.Now()
	err := s.OpenAISettlementRepository.FinishOpenAISettlement(ctx, id)
	if err == nil {
		s.finishEnd = time.Now()
	}
	return err
}

func TestOpenAIDurableSettlementSameTrafficAB(t *testing.T) {
	const samples = 32
	a := newOAReceiptHTTPFixture(t, config.OpenAISettlementOff, oaChatPath, false, integrationRedis)
	b := newOAReceiptHTTPFixture(t, config.OpenAISettlementEnabled, oaChatPath, false, integrationRedis)
	timing := &oaSettlementTimingStore{OpenAISettlementRepository: b.store.OpenAISettlementRepository}
	b.store.OpenAISettlementRepository = timing
	fixtures := []*oaReceiptHTTPFixture{a, b}
	type measurements struct{ first, last, handler, afterLast []time.Duration }
	var m [2]measurements
	phases := [...]struct {
		name string
		d    []time.Duration
	}{
		{name: "prepare_receipt"}, {name: "stage_receipt"}, {name: "before_apply"},
		{name: "apply_transaction"}, {name: "post_apply_before_finish"}, {name: "finish_receipt"}, {name: "after_finish"},
	}
	for i := -4; i < samples; i++ {
		for j := range fixtures {
			k := (i + j + 4) % 2 // alternate order on the same PG/Redis and workload
			f := fixtures[k]
			w := &oaSettlementTimeRecorder{ResponseRecorder: httptest.NewRecorder()}
			if k == 1 {
				*timing = oaSettlementTimingStore{OpenAISettlementRepository: timing.OpenAISettlementRepository}
			}
			started := time.Now()
			f.request(t.Context(), oaChatPath, oaChatBody, fmt.Sprintf("oa05-ab-%d", i), w)
			returned := time.Now()
			require.Equal(t, http.StatusOK, w.Code, w.Body.String())
			require.Contains(t, w.Body.String(), "[DONE]")
			require.False(t, w.first.IsZero())
			if k == 1 {
				points := [...]time.Time{w.last, timing.stageStart, timing.stageEnd, timing.applyStart,
					timing.applyEnd, timing.finishStart, timing.finishEnd, returned}
				for j := range phases {
					require.False(t, points[j+1].Before(points[j]), "missing or out-of-order phase %s", phases[j].name)
					if i >= 0 {
						phases[j].d = append(phases[j].d, points[j+1].Sub(points[j]))
					}
				}
			}
			if i >= 0 {
				m[k].first = append(m[k].first, w.first.Sub(started))
				m[k].last = append(m[k].last, w.last.Sub(started))
				m[k].handler = append(m[k].handler, returned.Sub(started))
				m[k].afterLast = append(m[k].afterLast, returned.Sub(w.last))
			}
			// Isolate each request with both financial/log paths confirmed. Polling
			// time is NOT included in first/last write or handler measurements.
			want := i + 5
			require.EventuallyWithT(t, func(c *assert.CollectT) {
				var count int
				assert.NoError(c, integrationDB.QueryRowContext(t.Context(), `SELECT COUNT(*) FROM usage_logs WHERE api_key_id=$1`, f.key.ID).Scan(&count))
				assert.Equal(c, want, count)
			}, 3*time.Second, 5*time.Millisecond)
		}
	}
	for k, f := range fixtures {
		f.assertLedger(t, samples+4, k == 1)
		for _, v := range []struct {
			name string
			d    []time.Duration
		}{{"first_write", m[k].first}, {"last_write", m[k].last}, {"handler_return", m[k].handler}, {"after_last_write", m[k].afterLast}} {
			slices.Sort(v.d)
			t.Logf("mode=%s same_sse=%d %s p50=%v p95=%v", f.cfg.Billing.OpenAISettlementMode, samples, v.name, v.d[samples/2-1], v.d[(samples*95+99)/100-1])
		}
	}
	for _, phase := range phases {
		slices.Sort(phase.d)
		t.Logf("mode=enabled same_sse=%d phase=%s p50=%v p95=%v", samples, phase.name, phase.d[samples/2-1], phase.d[(samples*95+99)/100-1])
	}
}
