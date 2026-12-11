//go:build unit

package routes

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Wei-Shaw/sub2api/internal/config"
	"github.com/Wei-Shaw/sub2api/internal/handler"
	adminhandler "github.com/Wei-Shaw/sub2api/internal/handler/admin"
	"github.com/Wei-Shaw/sub2api/internal/pkg/openai_compat"
	"github.com/Wei-Shaw/sub2api/internal/repository"
	"github.com/Wei-Shaw/sub2api/internal/server/middleware"
	"github.com/Wei-Shaw/sub2api/internal/service"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
)

const stageFixtureModel = "gpt-4o"
const stageFixtureChatBody = `{"model":"` + stageFixtureModel + `","messages":[{"role":"user","content":"hi"}],"stream":true}`
const stageFixtureKey = "openai-stage-fixture-key"

const stageChatRole = `data: {"id":"chatcmpl_fixture","model":"gpt-4o","choices":[{"index":0,"delta":{"role":"assistant"},"finish_reason":null}]}` + "\n\n"
const stageChatFinal = `data: {"id":"chatcmpl_fixture","choices":[{"index":0,"delta":{"content":"hello"},"finish_reason":null}]}` + "\n\n" +
	`data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}` + "\n\n" +
	`data: {"choices":[],"usage":{"prompt_tokens":11,"completion_tokens":4,"total_tokens":15}}` + "\n\n" + "data: [DONE]\n\n"

type stageKeyRepo struct{ keyBillingRouteAPIKeyRepo }

func (*stageKeyRepo) UpdateLastUsed(context.Context, int64, time.Time) error { return nil }

type stageSlotCache struct {
	compositeDispatchConcurrencyCache
	mu                                                           sync.Mutex
	user, account                                                string
	userAcquires, userReleases, accountAcquires, accountReleases int
	waiting                                                      chan struct{}
	waitOnce                                                     sync.Once
}

func (s *stageSlotCache) AcquireUserSlot(_ context.Context, _ int64, limit int, id string) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if limit != 1 {
		return false, fmt.Errorf("unexpected user limit: %d", limit)
	}
	if s.user != "" {
		return false, nil
	}
	s.user = id
	s.userAcquires++
	return true, nil
}

func (s *stageSlotCache) IncrementWaitCount(context.Context, int64, int) (bool, error) {
	if s.waiting != nil {
		s.waitOnce.Do(func() { close(s.waiting) })
	}
	return true, nil
}

func (s *stageSlotCache) ReleaseUserSlot(_ context.Context, _ int64, id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.user != id || id == "" {
		return fmt.Errorf("unexpected user release: %q", id)
	}
	s.user = ""
	s.userReleases++
	return nil
}

func (s *stageSlotCache) AcquireAccountSlot(_ context.Context, _ int64, limit int, id string) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if limit != 1 {
		return false, fmt.Errorf("unexpected account limit: %d", limit)
	}
	if s.account != "" {
		return false, nil
	}
	s.account = id
	s.accountAcquires++
	return true, nil
}

func (s *stageSlotCache) ReleaseAccountSlot(_ context.Context, _ int64, id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.account != id || id == "" {
		return fmt.Errorf("unexpected account release: %q", id)
	}
	s.account = ""
	s.accountReleases++
	return nil
}

func (s *stageSlotCache) assertReleased(t *testing.T, n int) {
	t.Helper()
	s.mu.Lock()
	defer s.mu.Unlock()
	require.Empty(t, s.user)
	require.Empty(t, s.account)
	require.Equal(t, n, s.userAcquires)
	require.Equal(t, n, s.userReleases)
	require.Equal(t, n, s.accountAcquires)
	require.Equal(t, n, s.accountReleases)
}

type stageUsageRepo struct {
	service.UsageLogRepository
	entered chan service.UsageLog
	finish  <-chan struct{}
}

func (r *stageUsageRepo) Create(ctx context.Context, log *service.UsageLog) (bool, error) {
	r.entered <- *log
	if r.finish != nil {
		select {
		case <-r.finish:
		case <-ctx.Done():
			return false, ctx.Err()
		}
	}
	return true, nil
}

type stageLoopbackUpstream struct {
	service.HTTPUpstream
	client *http.Client
}

func (u stageLoopbackUpstream) Do(req *http.Request, _ string, _ int64, _ int) (*http.Response, error) {
	return u.client.Do(req)
}

type stageSettingsRepo struct {
	service.SettingRepository
	monitoring atomic.Bool
}

func (r *stageSettingsRepo) GetValue(_ context.Context, key string) (string, error) {
	if key == service.SettingKeyOpsMonitoringEnabled {
		return fmt.Sprint(r.monitoring.Load()), nil
	} else if key == service.SettingKeyOpsRuntimeLogConfig {
		return "{}", nil
	}
	return "", service.ErrSettingNotFound
}

func (r *stageSettingsRepo) GetMultiple(context.Context, []string) (map[string]string, error) {
	return map[string]string{service.SettingKeyOpsMonitoringEnabled: fmt.Sprint(r.monitoring.Load())}, nil
}

func newStageGatewayRouter(baseURL string, supportsResponses bool, upstream service.HTTPUpstream, slots service.ConcurrencyCache, usage service.UsageLogRepository, pool *service.UsageRecordWorkerPool, settings *stageSettingsRepo, configure ...func(*service.Group, *compositeDispatchAccountRepo)) (*gin.Engine, *service.OpsService) {
	gin.SetMode(gin.TestMode)
	const accountID, groupID, userID = int64(4801), int64(4802), int64(4803)
	cfg := &config.Config{RunMode: config.RunModeSimple}
	cfg.Ops.Enabled = true
	cfg.Gateway.MaxBodySize = 1 << 20
	cfg.Gateway.TextMaxBodySize = 1 << 20
	cfg.Security.URLAllowlist.AllowInsecureHTTP = true
	cfg.Security.URLAllowlist.AllowPrivateHosts = true
	if upstream == nil {
		upstream = repository.NewHTTPUpstream(cfg)
	}
	group := &service.Group{ID: groupID, Platform: service.PlatformOpenAI, Status: service.StatusActive, Hydrated: true, RateMultiplier: 1}
	user := &service.User{ID: userID, Role: service.RoleUser, Status: service.StatusActive, Balance: 10, Concurrency: 1}
	key := &service.APIKey{ID: 4804, UserID: userID, Key: stageFixtureKey, Status: service.StatusActive, User: user, GroupID: &group.ID, Group: group}
	groupRepo := &keyBillingRouteGroupRepo{group: group}
	keys := service.NewAPIKeyService(&stageKeyRepo{keyBillingRouteAPIKeyRepo{apiKey: key}}, nil, groupRepo, nil, nil, nil, cfg)
	accounts := &compositeDispatchAccountRepo{accounts: []service.Account{{
		ID: accountID, Name: "loopback-openai", Platform: service.PlatformOpenAI, Type: service.AccountTypeAPIKey,
		Status: service.StatusActive, Schedulable: true, Concurrency: 1, Priority: 1, GroupIDs: []int64{groupID},
		Credentials: map[string]any{"api_key": "upstream-fixture-key", "base_url": baseURL},
		Extra:       map[string]any{openai_compat.ExtraKeyResponsesSupported: supportsResponses},
	}}}
	for _, f := range configure {
		f(group, accounts)
	}
	conc := service.NewConcurrencyService(slots)
	billing := service.NewBillingCacheService(nil, nil, nil, nil, nil, nil, cfg, nil)
	openAI := service.NewOpenAIGatewayService(accounts, usage, nil, nil, nil, nil, nil, cfg, nil, conc,
		service.NewBillingService(cfg, nil), nil, billing, upstream, &service.DeferredService{}, nil, nil, nil, nil, nil, nil, nil)
	ops := service.NewOpsService(nil, settings, cfg, nil, nil, nil, nil, nil, nil, nil, nil)
	router := gin.New()
	h := &handler.Handlers{Gateway: &handler.GatewayHandler{}, OpenAIGateway: handler.NewOpenAIGatewayHandler(openAI, conc, billing, keys, pool, nil, nil, ops, cfg)}
	RegisterGatewayRoutes(router, h, middleware.NewAPIKeyAuthMiddleware(keys, nil, cfg), keys, nil, ops, nil, nil, cfg)
	return router, ops
}

func stageGatewayRequest(ctx context.Context, path, key, body string) *http.Request {
	req := httptest.NewRequestWithContext(ctx, http.MethodPost, path, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	if key != "" {
		req.Header.Set("Authorization", "Bearer "+key)
	}
	return req
}

func stageAwait[T any](t *testing.T, event <-chan T, message string) T {
	t.Helper()
	select {
	case got := <-event:
		return got
	case <-time.After(5 * time.Second):
		t.Fatal(message)
	}
	var zero T
	return zero
}

func stageSamples(snapshot service.OpenAIHTTPStageSnapshot, ingress, wire, mode, body, stage, outcome string) uint64 {
	for _, series := range snapshot.Series {
		if series.Ingress == ingress && series.UpstreamProtocol == wire && series.ClientMode == mode && series.RequestBody == body && series.Stage == stage && series.Outcome == outcome {
			return series.Count
		}
	}
	return 0
}

// Real gateway routes + API Key auth + enforced slots + async worker. HTTP/1.1
// uses the production repository transport; HTTP/2 uses the TLS fixture's
// trusted client to avoid changing global CA trust for tests.
func TestOpenAIHTTPStagesNativeChatReleasesBothSlotsBeforeUpstreamEOF(t *testing.T) {
	for _, proto := range []int{1, 2} {
		t.Run(fmt.Sprintf("http%d", proto), func(t *testing.T) {
			firstReady, allowContent := make(chan int, 1), make(chan struct{})
			upstreamCanceled, allowEOF := make(chan struct{}), make(chan struct{})
			var calls atomic.Int32
			upstream := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/v1/chat/completions" {
					http.Error(w, r.URL.Path, http.StatusBadRequest)
					return
				}
				call := calls.Add(1)
				w.Header().Set("Content-Type", "text/event-stream")
				w.Header().Set("X-Request-Id", fmt.Sprintf("stage-test-%d", call))
				if call == 1 {
					_, _ = io.WriteString(w, ": heartbeat\n\n"+stageChatRole)
					_ = http.NewResponseController(w).Flush()
					firstReady <- r.ProtoMajor
					select {
					case <-allowContent:
					case <-r.Context().Done():
						return
					case <-allowEOF:
						return
					}
				}
				_, _ = io.WriteString(w, stageChatFinal)
				_ = http.NewResponseController(w).Flush()
				if call == 1 {
					select {
					case <-r.Context().Done():
						close(upstreamCanceled)
					case <-allowEOF:
					}
				}
			}))
			var transport service.HTTPUpstream
			if proto == 1 {
				upstream.Start()
			} else {
				upstream.EnableHTTP2 = true
				upstream.StartTLS()
				transport = stageLoopbackUpstream{client: upstream.Client()}
			}
			defer upstream.Close()
			defer close(allowEOF)
			pool := service.NewUsageRecordWorkerPoolWithOptions(service.UsageRecordWorkerPoolOptions{WorkerCount: 1, QueueSize: 4, TaskTimeout: 10 * time.Second})
			defer pool.Stop()
			permitUsage := make(chan struct{})
			unblockUsage := sync.OnceFunc(func() { close(permitUsage) })
			defer unblockUsage()
			usage := &stageUsageRepo{entered: make(chan service.UsageLog, 4), finish: permitUsage}
			slots := &stageSlotCache{waiting: make(chan struct{})}
			settings := &stageSettingsRepo{}
			settings.monitoring.Store(true)
			router, _ := newStageGatewayRouter(upstream.URL, false, transport, slots, usage, pool, settings)
			before := service.SnapshotOpenAIHTTPStages()
			start := func() <-chan *httptest.ResponseRecorder {
				out := make(chan *httptest.ResponseRecorder, 1)
				go func() {
					ctx, cancel := context.WithTimeout(t.Context(), 8*time.Second)
					defer cancel()
					w := httptest.NewRecorder()
					router.ServeHTTP(w, stageGatewayRequest(ctx, "/v1/chat/completions", stageFixtureKey, stageFixtureChatBody))
					out <- w
				}()
				return out
			}
			first := start()
			require.Equal(t, proto, stageAwait(t, firstReady, "first request did not hit the native Chat upstream"))
			second := start()
			stageAwait(t, slots.waiting, "second request never queued behind the first user slot")
			require.EqualValues(t, 1, calls.Load(), "upstream called despite the occupied slots")
			close(allowContent)
			for _, req := range []<-chan *httptest.ResponseRecorder{first, second} {
				w := stageAwait(t, req, "handler still waiting on open upstream body or occupied slots after [DONE]")
				require.Equal(t, http.StatusOK, w.Code, w.Body.String())
				require.Contains(t, w.Body.String(), "hello")
				require.Equal(t, 1, strings.Count(w.Body.String(), "data: [DONE]\n\n"))
				require.True(t, w.Flushed)
			}
			stageAwait(t, upstreamCanceled, "post-DONE upstream stream was not closed")
			slots.assertReleased(t, 2)
			firstUsage := stageAwait(t, usage.entered, "usage never reached asynchronous recorder")
			current := service.SnapshotOpenAIHTTPStages()
			for _, phase := range []string{"authentication", "body_read", "user_slot_acquire", "billing_admission", "account_selection", "account_slot_acquire", "upstream_response_headers", "upstream_first_effective_output", "upstream_exchange", "terminal_to_user_release", "terminal_to_account_release"} {
				require.EqualValues(t, 2, chatStageDelta(before, current, phase), phase)
			}
			require.Zero(t, chatStageDelta(before, current, "settlement"), "an enqueued or in-progress task is not settled")
			unblockUsage()
			secondUsage := stageAwait(t, usage.entered, "second request lost its usage record")
			pool.Stop()
			require.Empty(t, usage.entered, "a request recorded usage more than once")
			require.NotEqual(t, firstUsage.RequestID, secondUsage.RequestID)
			for _, row := range []service.UsageLog{firstUsage, secondUsage} {
				require.Equal(t, 11, row.InputTokens)
				require.Equal(t, 4, row.OutputTokens)
			}
			require.EqualValues(t, 2, chatStageDelta(before, service.SnapshotOpenAIHTTPStages(), "settlement"))
		})
	}
}

func chatStageDelta(before, after service.OpenAIHTTPStageSnapshot, stage string) uint64 {
	return stageSamples(after, "chat_completions", "chat_http", "stream", "le_16_kib", stage, "success") -
		stageSamples(before, "chat_completions", "chat_http", "stream", "le_16_kib", stage, "success")
}

type stageFuncUpstream struct {
	service.HTTPUpstream
	respond func(*http.Request, int64) (*http.Response, error)
}

func (u stageFuncUpstream) Do(req *http.Request, _ string, accountID int64, _ int) (*http.Response, error) {
	return u.respond(req, accountID)
}

func stageFixtureUpstreamResponse(status int, contentType, body string) *http.Response {
	return &http.Response{
		StatusCode: status,
		Header:     http.Header{"Content-Type": {contentType}, "X-Request-Id": {"stage-upstream-fixture"}},
		Body:       io.NopCloser(strings.NewReader(body)),
	}
}

const stageChatBufferedRequest = `{"model":"gpt-4o","messages":[{"role":"user","content":"hi"}]}`
const stageChatBufferedResponse = `{"id":"chatcmpl_fixture","object":"chat.completion","model":"gpt-4o","choices":[{"index":0,"message":{"role":"assistant","content":"hello"},"finish_reason":"stop"}],"usage":{"prompt_tokens":11,"completion_tokens":4,"total_tokens":15}}`
const stageResponsesRequest = `{"model":"gpt-4o","input":"hi","stream":true}`
const stageResponsesSSE = "data: " + `{"type":"response.created","response":{"id":"resp_fixture","object":"response","model":"gpt-4o","status":"in_progress","output":[]}}` + "\n\n" +
	"data: " + `{"type":"response.output_text.delta","item_id":"msg_fixture","output_index":0,"content_index":0,"delta":"hello"}` + "\n\n" +
	"data: " + `{"type":"response.completed","response":{"id":"resp_fixture","object":"response","model":"gpt-4o","status":"completed","output":[{"id":"msg_fixture","type":"message","role":"assistant","status":"completed","content":[{"type":"output_text","text":"hello"}]}],"usage":{"input_tokens":11,"output_tokens":4,"total_tokens":15}}}` + "\n\n"

func TestOpenAIHTTPStagesAuthAndHotSwitch(t *testing.T) {
	var calls int
	upstream := stageFuncUpstream{respond: func(req *http.Request, _ int64) (*http.Response, error) {
		calls++
		require.Equal(t, "/v1/chat/completions", req.URL.Path)
		return stageFixtureUpstreamResponse(http.StatusOK, "application/json", stageChatBufferedResponse), nil
	}}
	settings := &stageSettingsRepo{}
	settings.monitoring.Store(true)
	usage := &stageUsageRepo{entered: make(chan service.UsageLog, 4)}
	router, ops := newStageGatewayRouter("http://127.0.0.1", false, upstream, &stageSlotCache{}, usage, nil, settings)
	request := func(key string, want int) {
		w := httptest.NewRecorder()
		router.ServeHTTP(w, stageGatewayRequest(t.Context(), "/v1/chat/completions", key, stageChatBufferedRequest))
		require.Equal(t, want, w.Code, w.Body.String())
	}
	snapshot := service.SnapshotOpenAIHTTPStages
	before := snapshot()
	request("", http.StatusUnauthorized)
	after := snapshot()
	failed := func(stage string) uint64 {
		return stageSamples(after, "chat_completions", "unknown", "unknown", "unknown", stage, "failure") -
			stageSamples(before, "chat_completions", "unknown", "unknown", "unknown", stage, "failure")
	}
	require.EqualValues(t, 1, failed("authentication"))
	require.Zero(t, failed("body_read"))
	require.Zero(t, failed("upstream_exchange"))
	require.Zero(t, calls)

	ops.SetMonitoringEnabled(false)
	request(stageFixtureKey, http.StatusOK)
	require.Equal(t, after, snapshot(), "disabled collector added samples")
	ops.SetMonitoringEnabled(true)
	request(stageFixtureKey, http.StatusOK)
	current := snapshot()
	buffered := func(stage string) uint64 {
		return stageSamples(current, "chat_completions", "chat_http", "buffered", "le_16_kib", stage, "success") -
			stageSamples(after, "chat_completions", "chat_http", "buffered", "le_16_kib", stage, "success")
	}
	for _, phase := range []string{"authentication", "body_read", "upstream_response_headers", "upstream_exchange"} {
		require.EqualValues(t, 1, buffered(phase), phase)
	}
	require.Zero(t, buffered("upstream_first_effective_output"), "buffered reply fabricated a first output sample")
	require.Equal(t, 2, calls)
}

func TestOpenAIHTTPStagesActualWireProtocol(t *testing.T) {
	for _, tc := range []struct {
		name, path, body, ingress, wire string
		responses, retry                bool
	}{
		{"native_responses", "/v1/responses", stageResponsesRequest, "responses", "responses_http", true, false},
		{"chat_to_responses", "/v1/chat/completions", stageFixtureChatBody, "chat_completions", "responses_http", true, false},
		{"responses_to_chat", "/v1/responses", stageResponsesRequest, "responses", "chat_http", false, false},
		{"chat_structured_input_retry", "/v1/chat/completions", stageFixtureChatBody, "chat_completions", "chat_http", true, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var paths []string
			upstream := stageFuncUpstream{respond: func(req *http.Request, _ int64) (*http.Response, error) {
				paths = append(paths, req.URL.Path)
				if tc.retry && len(paths) == 1 {
					return stageFixtureUpstreamResponse(http.StatusBadRequest, "application/json", `{"error":{"code":"invalid_type","param":"input","message":"Expected a string, but got an array instead."}}`), nil
				}
				if req.URL.Path == "/v1/responses" {
					return stageFixtureUpstreamResponse(http.StatusOK, "text/event-stream", stageResponsesSSE), nil
				}
				require.Equal(t, "/v1/chat/completions", req.URL.Path)
				return stageFixtureUpstreamResponse(http.StatusOK, "text/event-stream", stageChatRole+stageChatFinal), nil
			}}
			settings := &stageSettingsRepo{}
			settings.monitoring.Store(true)
			usage := &stageUsageRepo{entered: make(chan service.UsageLog, 2)}
			router, _ := newStageGatewayRouter("http://127.0.0.1", tc.responses, upstream, &stageSlotCache{}, usage, nil, settings)
			before := service.SnapshotOpenAIHTTPStages()
			w := httptest.NewRecorder()
			router.ServeHTTP(w, stageGatewayRequest(t.Context(), tc.path, stageFixtureKey, tc.body))
			require.Equal(t, http.StatusOK, w.Code, w.Body.String())
			require.Contains(t, w.Body.String(), "hello")
			wantPath := "/v1/chat/completions"
			if tc.wire == "responses_http" {
				wantPath = "/v1/responses"
			}
			if tc.retry {
				require.Equal(t, []string{"/v1/responses", wantPath}, paths)
			} else {
				require.Equal(t, []string{wantPath}, paths)
			}
			after := service.SnapshotOpenAIHTTPStages()
			delta := func(wire, stage, outcome string) uint64 {
				return stageSamples(after, tc.ingress, wire, "stream", "le_16_kib", stage, outcome) -
					stageSamples(before, tc.ingress, wire, "stream", "le_16_kib", stage, outcome)
			}
			for _, phase := range []string{"body_read", "upstream_exchange", "upstream_response_headers", "upstream_first_effective_output"} {
				require.EqualValues(t, 1, delta(tc.wire, phase, "success"), phase)
			}
			otherWire := "chat_http"
			if tc.wire == "chat_http" {
				otherWire = "responses_http"
			}
			require.Zero(t, delta(otherWire, "upstream_exchange", "success"))
			if tc.retry {
				require.EqualValues(t, 1, delta("responses_http", "upstream_exchange", "failure"))
				require.EqualValues(t, 1, delta("responses_http", "upstream_response_headers", "failure"))
				require.Zero(t, delta("responses_http", "upstream_first_effective_output", "failure"))
				require.Zero(t, delta("responses_http", "terminal_to_account_release", "failure"))
			}
		})
	}
}

func TestOpenAIHTTPStagesAdminRoute(t *testing.T) {
	gin.SetMode(gin.TestMode)
	settings := &stageSettingsRepo{}
	settings.monitoring.Store(true)
	ops := service.NewOpsService(nil, settings, &config.Config{Ops: config.OpsConfig{Enabled: true}}, nil, nil, nil, nil, nil, nil, nil, nil)
	router := gin.New()
	h := &handler.Handlers{Admin: &handler.AdminHandlers{Ops: adminhandler.NewOpsHandler(ops)}}
	adminAuth := middleware.AdminAuthMiddleware(func(c *gin.Context) {
		switch c.GetHeader("Authorization") {
		case "Bearer stage-admin-fixture":
			c.Next()
		case "":
			middleware.AbortWithError(c, http.StatusUnauthorized, "UNAUTHORIZED", "Authorization required")
		default:
			middleware.AbortWithError(c, http.StatusForbidden, "FORBIDDEN", "Admin access required")
		}
	})
	auditLog := middleware.AuditLogMiddleware(func(c *gin.Context) { c.Next() })
	stepUp := middleware.StepUpAuthMiddleware(func(c *gin.Context) { c.Next() })
	RegisterAdminRoutes(router.Group("/api/v1"), h, adminAuth, auditLog, stepUp, nil, nil)
	const path = "/api/v1/admin/ops/dashboard/openai-http-stages"
	request := func(auth string, want int) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, path, nil)
		if auth != "" {
			req.Header.Set("Authorization", "Bearer "+auth)
		}
		router.ServeHTTP(w, req)
		require.Equal(t, want, w.Code, w.Body.String())
		return w
	}
	request("", http.StatusUnauthorized)
	request("stage-user-fixture", http.StatusForbidden)
	w := request("stage-admin-fixture", http.StatusOK)
	require.Equal(t, "no-store", w.Header().Get("Cache-Control"))
	require.Contains(t, w.Body.String(), `"scope":"process_lifetime"`)
	ops.SetMonitoringEnabled(false)
	request("stage-admin-fixture", http.StatusNotFound)
}
