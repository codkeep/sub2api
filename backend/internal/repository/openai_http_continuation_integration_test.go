//go:build integration

package repository

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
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
	"github.com/redis/go-redis/v9"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"
)

type openAIContinuationCache struct {
	*gatewayCache
	entered      chan struct{}
	release      <-chan struct{}
	failWrite    atomic.Bool
	failRead     atomic.Bool
	failReadOnce atomic.Bool
	writes       atomic.Int64
}

func (c *openAIContinuationCache) SetHTTPResponseBinding(ctx context.Context, groupID int64, keys [3]string, binding service.OpenAIHTTPResponseBinding, ttl time.Duration) error {
	if c.writes.Add(1) == 1 && c.entered != nil {
		close(c.entered)
		select {
		case <-c.release:
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	if c.failWrite.Load() {
		return errors.New("fixture: Redis write unavailable")
	}
	return c.gatewayCache.SetHTTPResponseBinding(ctx, groupID, keys, binding, ttl)
}

func (c *openAIContinuationCache) GetHTTPResponseBinding(ctx context.Context, groupID int64, keys [3]string) (service.OpenAIHTTPResponseBinding, error) {
	if c.failRead.Load() || c.failReadOnce.Swap(false) {
		return service.OpenAIHTTPResponseBinding{}, errors.New("fixture: Redis read unavailable")
	}
	return c.gatewayCache.GetHTTPResponseBinding(ctx, groupID, keys)
}

type openAIContinuationCall struct {
	accountID  int64
	previousID string
}

type openAIContinuationUpstream struct {
	service.HTTPUpstream
	id       string
	forceSSE bool
	calls    chan openAIContinuationCall
	seq      atomic.Int64
}

func (u *openAIContinuationUpstream) Do(req *http.Request, _ string, accountID int64, _ int) (*http.Response, error) {
	if req.URL.Path != "/v1/responses" {
		return nil, fmt.Errorf("unexpected upstream path %q", req.URL.Path)
	}
	body, err := io.ReadAll(req.Body)
	if err != nil {
		return nil, err
	}
	seq := u.seq.Add(1)
	u.calls <- openAIContinuationCall{accountID: accountID, previousID: gjson.GetBytes(body, "previous_response_id").String()}
	id := u.id
	if seq != 1 {
		id = fmt.Sprintf("%s_%d", u.id, seq)
	}
	response := fmt.Sprintf(`{"id":%q,"object":"response","created_at":1700000000,"model":"gpt-5.4","status":"completed","output":[{"type":"message","role":"assistant","content":[{"type":"output_text","text":"hi"}]}],"usage":{"input_tokens":11,"output_tokens":4,"total_tokens":15}}`, id)
	h := make(http.Header)
	h.Set("X-Request-Id", id)
	h.Set("Content-Type", "application/json")
	if u.forceSSE || gjson.GetBytes(body, "stream").Bool() {
		h.Set("Content-Type", "text/event-stream")
		response = fmt.Sprintf("event: response.created\ndata: {\"type\":\"response.created\",\"sequence_number\":0,\"response\":{\"id\":%q}}\n\n"+
			"event: response.output_text.delta\ndata: {\"type\":\"response.output_text.delta\",\"sequence_number\":1,\"delta\":\"hi\"}\n\n"+
			"event: response.completed\ndata: {\"type\":\"response.completed\",\"sequence_number\":2,\"response\":%s}\n\n", id, response)
	}
	return &http.Response{StatusCode: http.StatusOK, Header: h, Body: io.NopCloser(strings.NewReader(response))}, nil
}

// Records client-visible write/flush milestones without a data race on Body.
// Only the serving goroutine reads/writes the recorder until handler completion.
type openAIContinuationRecorder struct {
	*httptest.ResponseRecorder
	published chan string
}

func (w *openAIContinuationRecorder) Write(p []byte) (int, error) {
	n, err := w.ResponseRecorder.Write(p)
	if !strings.HasPrefix(w.Header().Get("Content-Type"), "text/event-stream") {
		w.publish()
	}
	return n, err
}

func (w *openAIContinuationRecorder) Flush() {
	w.ResponseRecorder.Flush()
	w.publish()
}

func (w *openAIContinuationRecorder) publish() {
	select {
	case w.published <- w.Body.String():
	default:
	}
}

func awaitOpenAIContinuation[T any](t *testing.T, ch <-chan T) T {
	t.Helper()
	select {
	case v := <-ch:
		return v
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for Responses fixture")
		var zero T
		return zero
	}
}

func openAIContinuationRequest(ctx context.Context, key *service.APIKey, stream bool, previousID string) *http.Request {
	body := fmt.Sprintf(`{"model":"gpt-5.4","input":"hi","max_output_tokens":16,"stream":%t,"prompt_cache_key":%q`, stream, uuid.NewString())
	if previousID != "" {
		body += fmt.Sprintf(`,"previous_response_id":%q`, previousID)
	}
	req := httptest.NewRequestWithContext(ctx, http.MethodPost, "/v1/responses", strings.NewReader(body+"}"))
	req.Header.Set("Authorization", "Bearer "+key.Key)
	req.Header.Set("Content-Type", "application/json")
	return req
}

func TestOpenAIHTTPContinuationWithPostgresAndRedis(t *testing.T) {
	gin.SetMode(gin.TestMode)
	for _, tc := range []struct {
		name                                                     string
		stream, passthrough, forceSSE, writeFailure, checkLegacy bool
	}{
		{name: "json", checkLegacy: true},
		{name: "sse", stream: true},
		{name: "passthrough_json", passthrough: true},
		{name: "passthrough_sse", passthrough: true, stream: true},
		{name: "aggregated_sse", forceSSE: true},
		{name: "passthrough_aggregated_sse", passthrough: true, forceSSE: true},
		{name: "json_write_failure", writeFailure: true},
		{name: "sse_write_failure", stream: true, passthrough: true, writeFailure: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := t.Context()
			client := testEntClient(t)
			user := mustCreateUser(t, client, &service.User{Balance: 10, Concurrency: 4})
			group := mustCreateGroup(t, client, &service.Group{Name: "oa03-" + uuid.NewString(), Platform: service.PlatformOpenAI, RateMultiplier: 1})
			newKey := func(userID, groupID int64) *service.APIKey {
				return mustCreateApiKey(t, client, &service.APIKey{Key: "sk-oa03-fixture-" + uuid.NewString(), UserID: userID, GroupID: &groupID, Quota: 10})
			}
			keyA, keyB := newKey(user.ID, group.ID), newKey(user.ID, group.ID)
			newAccount := func(priority int) *service.Account {
				a := mustCreateAccount(t, client, &service.Account{
					Name: "oa03-" + uuid.NewString(), Platform: group.Platform, Type: service.AccountTypeAPIKey, Concurrency: 4, Priority: priority,
					Credentials: map[string]any{"api_key": "fixture-upstream-key", "base_url": "http://127.0.0.1"},
					Extra:       map[string]any{openai_compat.ExtraKeyResponsesSupported: true, "openai_passthrough": tc.passthrough},
				})
				return a
			}
			owner, other := newAccount(10), newAccount(1)
			mustBindAccountToGroup(t, client, owner.ID, group.ID, 10)
			up := &openAIContinuationUpstream{id: "resp_oa03_" + uuid.NewString(), forceSSE: tc.forceSSE, calls: make(chan openAIContinuationCall, 32)}
			cfg := &config.Config{RunMode: config.RunModeStandard}
			cfg.Gateway.MaxBodySize = 1 << 20
			cfg.Gateway.TextMaxBodySize = 1 << 20
			cfg.Security.URLAllowlist.AllowInsecureHTTP = true
			cfg.Security.URLAllowlist.AllowPrivateHosts = true
			makeNode := func() (*gin.Engine, *service.OpenAIGatewayService, *openAIContinuationCache) {
				// Separate client pools, gateway state stores, and auth/billing services.
				opts := *integrationRedis.Options()
				rdb := redis.NewClient(&opts)
				t.Cleanup(func() { _ = rdb.Close() })
				cache := &openAIContinuationCache{gatewayCache: &gatewayCache{rdb: rdb}}
				users, groups := NewUserRepository(client, integrationDB), NewGroupRepository(client, integrationDB)
				keys, subs := NewAPIKeyRepository(client, integrationDB), NewUserSubscriptionRepository(client)
				keyService := service.NewAPIKeyService(keys, users, groups, subs, nil, nil, cfg)
				billing := service.NewBillingCacheService(NewBillingCache(rdb), users, subs, keys, nil, nil, cfg, nil)
				t.Cleanup(billing.Stop)
				subService := service.NewSubscriptionService(groups, subs, billing, client, cfg)
				t.Cleanup(subService.Stop)
				concurrency := service.NewConcurrencyService(NewConcurrencyCache(rdb, 1, 60))
				gateway := service.NewOpenAIGatewayService(NewAccountRepository(client, integrationDB, nil), NewUsageLogRepository(client, integrationDB),
					NewUsageBillingRepository(client, integrationDB), users, subs, nil, cache, cfg, nil, concurrency,
					service.NewBillingService(cfg, nil), nil, billing, up, &service.DeferredService{}, nil, nil, nil, nil, nil, nil, nil)
				h := handler.NewOpenAIGatewayHandler(gateway, concurrency, billing, keyService, nil, nil, nil, nil, cfg)
				r := gin.New()
				r.Use(gin.HandlerFunc(middleware.NewAPIKeyAuthMiddleware(keyService, subService, cfg)))
				r.POST("/v1/responses", h.Responses)
				return r, gateway, cache
			}
			a, _, cacheA := makeNode()
			b, gatewayB, cacheB := makeNode()
			gate := make(chan struct{})
			release := sync.OnceFunc(func() { close(gate) })
			cacheA.entered, cacheA.release = make(chan struct{}), gate
			cacheA.failWrite.Store(tc.writeFailure)
			w := &openAIContinuationRecorder{ResponseRecorder: httptest.NewRecorder(), published: make(chan string, 16)}
			done := make(chan struct{})
			go func() {
				defer close(done)
				a.ServeHTTP(w, openAIContinuationRequest(ctx, keyA, tc.stream, ""))
			}()
			defer func() { release(); awaitOpenAIContinuation(t, done) }()
			awaitOpenAIContinuation(t, cacheA.entered)
			require.Equal(t, openAIContinuationCall{accountID: owner.ID}, awaitOpenAIContinuation(t, up.calls))
			if tc.stream {
				first := awaitOpenAIContinuation(t, w.published)
				require.Contains(t, first, `"delta":"hi"`, "first effective output must not wait for Redis")
				require.NotContains(t, first, `"type":"response.completed"`)
			} else {
				require.Empty(t, w.published, "JSON must not be visible before Redis commit")
			}
			require.Empty(t, w.published, "no terminal write while state is held")
			// Make a better-priority account available before A publishes. B must
			// be able to start immediately on visibility, without fixture SQL in between.
			if !tc.writeFailure {
				mustBindAccountToGroup(t, client, other.ID, group.ID, 1)
			}
			started := time.Now()
			release()
			visible := awaitOpenAIContinuation(t, w.published)
			t.Logf("local gate release to visible response: %s", time.Since(started))

			requestB := func(key *service.APIKey, id string, wantStatus int) *httptest.ResponseRecorder {
				t.Helper()
				wb := httptest.NewRecorder()
				b.ServeHTTP(wb, openAIContinuationRequest(ctx, key, false, id))
				require.Equal(t, wantStatus, wb.Code, wb.Body.String())
				return wb
			}
			if tc.writeFailure {
				if tc.stream {
					// An SSE frame's last event field wins, as used by SDK parsers.
					final := strings.Split(strings.TrimSpace(visible), "\n\n")
					var event, data string
					for _, line := range strings.Split(final[len(final)-1], "\n") {
						if v, ok := strings.CutPrefix(line, "event: "); ok {
							event = v
						}
						if v, ok := strings.CutPrefix(line, "data: "); ok {
							data = v
						}
					}
					require.Equal(t, "response.failed", event)
					require.Equal(t, "response.failed", gjson.Get(data, "type").String())
					require.EqualValues(t, 2, gjson.Get(data, "sequence_number").Int())
					require.Equal(t, "response_state_unavailable", gjson.Get(data, "response.error.code").String())
					require.NotContains(t, visible, `"type":"response.completed"`)
				} else {
					require.Equal(t, "response_state_unavailable", gjson.Get(visible, "error.code").String())
				}
				requestB(keyB, up.id, http.StatusBadRequest)
				require.EqualValues(t, 1, up.seq.Load(), "state failure must not replay the upstream generation")
			} else {
				if tc.stream {
					require.Contains(t, visible, `"type":"response.completed"`)
				} else {
					require.Equal(t, up.id, gjson.Get(visible, "id").String())
				}
				// B continues as soon as A's response is client-visible, not after A's handler returns.
				requestB(keyB, up.id, http.StatusOK)
				require.Equal(t, openAIContinuationCall{accountID: owner.ID, previousID: up.id}, awaitOpenAIContinuation(t, up.calls))
			}
			awaitOpenAIContinuation(t, done)
			if tc.writeFailure && !tc.stream {
				require.Equal(t, http.StatusFailedDependency, w.Code, w.Body.String())
				require.Equal(t, "false", w.Header().Get("x-should-retry"))
			} else {
				require.Equal(t, http.StatusOK, w.Code, w.Body.String())
			}
			require.EqualValues(t, 1, cacheA.writes.Load())
			var count, input, output int
			var cost, quota float64
			require.NoError(t, integrationDB.QueryRowContext(ctx, `SELECT COUNT(*), COALESCE(SUM(input_tokens),0), COALESCE(SUM(output_tokens),0), COALESCE(SUM(actual_cost),0) FROM usage_logs WHERE api_key_id = $1`, keyA.ID).Scan(&count, &input, &output, &cost))
			require.Equal(t, 1, count)
			require.Equal(t, 11, input)
			require.Equal(t, 4, output)
			require.Positive(t, cost)
			require.NoError(t, integrationDB.QueryRowContext(ctx, `SELECT quota_used FROM api_keys WHERE id = $1`, keyA.ID).Scan(&quota))
			require.InDelta(t, cost, quota, 1e-8)

			if !tc.checkLegacy {
				return
			}
			legacyAccountKey := func(id string) string { return fmt.Sprintf("openai:response:%x", sha256.Sum256([]byte(id))) }
			// Old readers recognize new writes; new readers accept complete old keys.
			oldReaderAccount, err := cacheB.GetSessionAccountID(ctx, group.ID, legacyAccountKey(up.id))
			require.NoError(t, err)
			require.Equal(t, owner.ID, oldReaderAccount)
			legacyOwned, err := gatewayB.ValidateOpenAIHTTPResponseOwner(ctx, group.ID, up.id, user.ID, keyB.ID)
			require.NoError(t, err)
			require.True(t, legacyOwned)
			legacyID := "resp_oa03_legacy"
			require.NoError(t, cacheB.SetSessionAccountID(ctx, group.ID, legacyAccountKey(legacyID), owner.ID, time.Hour))
			requestB(keyB, legacyID, http.StatusBadRequest) // account alone is not ownership
			require.NoError(t, gatewayB.BindOpenAIHTTPResponseOwner(ctx, group.ID, legacyID, user.ID, keyA.ID))
			requestB(keyB, legacyID, http.StatusOK)
			require.Equal(t, openAIContinuationCall{accountID: owner.ID, previousID: legacyID}, awaitOpenAIContinuation(t, up.calls))
			before := up.seq.Load()
			outsider := mustCreateUser(t, client, &service.User{Balance: 10, Concurrency: 4})
			otherGroup := mustCreateGroup(t, client, &service.Group{Name: "oa03-" + uuid.NewString(), Platform: service.PlatformOpenAI, RateMultiplier: 1})
			requestB(newKey(outsider.ID, group.ID), up.id, http.StatusBadRequest)
			requestB(newKey(user.ID, otherGroup.ID), up.id, http.StatusBadRequest)
			cacheB.failRead.Store(true)
			requestB(keyB, up.id, http.StatusServiceUnavailable)
			cacheB.failRead.Store(false)
			require.NoError(t, cacheB.DeleteSessionAccountID(ctx, group.ID, legacyAccountKey(legacyID)))
			requestB(keyB, legacyID, http.StatusServiceUnavailable)
			require.NoError(t, client.Account.UpdateOneID(owner.ID).SetSchedulable(false).Exec(ctx))
			requestB(keyB, up.id, http.StatusServiceUnavailable)
			require.NoError(t, client.Account.UpdateOneID(owner.ID).SetSchedulable(true).Exec(ctx))
			require.Equal(t, before, up.seq.Load(), "no foreign, incomplete, or unavailable binding may call another account")
			requestB(keyB, up.id, http.StatusOK)
			require.Equal(t, openAIContinuationCall{accountID: owner.ID, previousID: up.id}, awaitOpenAIContinuation(t, up.calls))
			assertOpenAIContinuationSDKRetry(t, b, cacheB, keyB, up)
		})
	}
}

func assertOpenAIContinuationSDKRetry(t *testing.T, router *gin.Engine, cache *openAIContinuationCache, key *service.APIKey, up *openAIContinuationUpstream) {
	t.Helper()
	t.Run("python_sdk_default_retries", func(t *testing.T) {
		python := os.Getenv("OA03_OPENAI_SDK_PYTHON")
		if python == "" {
			t.Skip("set OA03_OPENAI_SDK_PYTHON to a Python with the OpenAI SDK installed")
		}
		var requests atomic.Int64
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			requests.Add(1)
			router.ServeHTTP(w, r)
		}))
		defer srv.Close()
		runSDK := func(mode string) {
			t.Helper()
			ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
			defer cancel()
			cmd := exec.CommandContext(ctx, python, "-c", oa03PythonSDKProgram, srv.URL+"/v1", up.id, mode)
			cmd.Env = append(os.Environ(), "OA03_FIXTURE_KEY="+key.Key)
			out, err := cmd.CombinedOutput()
			require.NoError(t, err, "%s", out)
			t.Logf("%s: %s", mode, strings.TrimSpace(string(out)))
		}
		count := func() int64 {
			var n int64
			require.NoError(t, integrationDB.QueryRowContext(t.Context(), `SELECT count(*) FROM usage_logs WHERE api_key_id=$1`, key.ID).Scan(&n))
			return n
		}
		beforeRows, beforeCalls := count(), up.seq.Load()
		cache.failReadOnce.Store(true)
		runSDK("pre")
		require.EqualValues(t, 2, requests.Load(), "SDK must retry a transient read failure")
		require.Equal(t, beforeCalls+1, up.seq.Load(), "the 503 happened before generation")
		require.Eventually(t, func() bool { return count() == beforeRows+1 }, 3*time.Second, 25*time.Millisecond)

		beforeRows, beforeCalls = count(), up.seq.Load()
		cache.failWrite.Store(true)
		runSDK("post")
		require.EqualValues(t, 3, requests.Load(), "SDK must not retry after upstream generation")
		require.Equal(t, beforeCalls+1, up.seq.Load())
		require.Eventually(t, func() bool { return count() == beforeRows+1 }, 3*time.Second, 25*time.Millisecond)
	})
}

const oa03PythonSDKProgram = `
import os
import sys
import httpx
import openai
base, previous_id, mode = sys.argv[1:]
with openai.OpenAI(base_url=base, api_key=os.environ["OA03_FIXTURE_KEY"],
                   http_client=httpx.Client(trust_env=False), timeout=5) as client:
    args = dict(model="gpt-5.4", input="hi")
    if mode == "pre":
        assert client.responses.create(previous_response_id=previous_id, **args).id
    else:
        try:
            client.responses.create(**args)
        except openai.APIStatusError as e:
            assert e.status_code == 424, e.status_code
            assert e.response.headers["x-should-retry"] == "false"
            assert e.code == "response_state_unavailable", e.code
        else:
            raise AssertionError("expected a post-generation state error")
print("OpenAI Python SDK", openai.__version__)
`

func TestOpenAIContinuationRedisSocketDeadline(t *testing.T) {
	host, port, err := net.SplitHostPort(integrationRedis.Options().Addr)
	require.NoError(t, err)
	n, err := strconv.Atoi(port)
	require.NoError(t, err)
	cfg := &config.Config{}
	cfg.Redis.Host, cfg.Redis.Port = host, n
	cfg.Redis.ReadTimeoutSeconds, cfg.Redis.WriteTimeoutSeconds = 15, 15
	rdb := InitRedis(cfg)
	t.Cleanup(func() { _ = rdb.Close() })
	require.NoError(t, rdb.Ping(t.Context()).Err())
	store := service.NewOpenAIWSStateStore(&gatewayCache{rdb: rdb}).(interface {
		BindHTTPResponse(context.Context, int64, string, service.OpenAIHTTPResponseBinding, time.Duration) error
		GetHTTPResponse(context.Context, int64, string) (service.OpenAIHTTPResponseBinding, error)
	})
	for _, mode := range []string{"mget", "transaction_reply"} {
		t.Run(mode, func(t *testing.T) {
			ctx := t.Context()
			id := "resp_deadline_" + uuid.NewString()
			binding := service.OpenAIHTTPResponseBinding{AccountID: 11, UserID: 22, APIKeyID: 33}
			if mode == "mget" {
				require.NoError(t, store.BindHTTPResponse(ctx, 1, id, binding, time.Minute))
			}
			require.NoError(t, integrationRedis.Do(ctx, "CLIENT", "PAUSE", 10000, "ALL").Err())
			defer func() { require.NoError(t, integrationRedis.Do(ctx, "CLIENT", "UNPAUSE").Err()) }()
			start := time.Now()
			if mode == "mget" {
				_, err = store.GetHTTPResponse(ctx, 1, id)
			} else {
				err = store.BindHTTPResponse(ctx, 1, id, binding, time.Minute)
			}
			elapsed := time.Since(start)
			require.Error(t, err)
			require.GreaterOrEqual(t, elapsed, 2500*time.Millisecond)
			require.Less(t, elapsed, 4500*time.Millisecond, "15s socket timeout must not override the state deadline")
			t.Logf("real Redis %s elapsed %s: %v", mode, elapsed, err)
		})
	}
}

func BenchmarkOpenAIHTTPResponseStateRedis(b *testing.B) {
	ctx := b.Context()
	cache := &gatewayCache{rdb: integrationRedis}
	keys := [3]string{"oa03-bench-" + uuid.NewString(), "oa03-bench-" + uuid.NewString(), "oa03-bench-" + uuid.NewString()}
	ids := [3]int64{11, 22, 33}
	const groupID int64 = 1
	binding := service.OpenAIHTTPResponseBinding{AccountID: ids[0], UserID: ids[1], APIKeyID: ids[2]}
	require.NoError(b, cache.SetHTTPResponseBinding(ctx, groupID, keys, binding, time.Hour))
	b.Run("write_legacy_3_set", func(b *testing.B) {
		b.ReportAllocs()
		for b.Loop() {
			for i, key := range keys {
				if err := cache.SetSessionAccountID(ctx, groupID, key, ids[i], time.Hour); err != nil {
					b.Fatal(err)
				}
			}
		}
	})
	b.Run("write_atomic_exec", func(b *testing.B) {
		b.ReportAllocs()
		for b.Loop() {
			if err := cache.SetHTTPResponseBinding(ctx, groupID, keys, binding, time.Hour); err != nil {
				b.Fatal(err)
			}
		}
	})
	b.Run("read_legacy_3_get", func(b *testing.B) {
		b.ReportAllocs()
		for b.Loop() {
			for _, key := range keys {
				if _, err := cache.GetSessionAccountID(ctx, groupID, key); err != nil {
					b.Fatal(err)
				}
			}
		}
	})
	b.Run("read_atomic_mget", func(b *testing.B) {
		b.ReportAllocs()
		for b.Loop() {
			if _, err := cache.GetHTTPResponseBinding(ctx, groupID, keys); err != nil {
				b.Fatal(err)
			}
		}
	})
}
