//go:build unit

package routes

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/Wei-Shaw/sub2api/internal/server/middleware"
	"github.com/Wei-Shaw/sub2api/internal/service"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
)

type stageAfterRead struct {
	atStart func()
	rest    io.Reader
}

func (r *stageAfterRead) Read(p []byte) (int, error) {
	if r.atStart != nil {
		r.atStart()
		r.atStart = nil
	}
	return r.rest.Read(p)
}

func TestOpenAIHTTPStagesFirstOutputExcludesPrelude(t *testing.T) {
	const emptyTool = "data: {\"choices\":[{\"index\":0,\"delta\":{\"tool_calls\":[{\"index\":0,\"function\":{\"arguments\":\"\"}}]}}]}\n\n"
	upstream := stageFuncUpstream{respond: func(*http.Request, int64) (*http.Response, error) {
		r := stageFixtureUpstreamResponse(http.StatusOK, "text/event-stream", "")
		r.Body = io.NopCloser(io.MultiReader(strings.NewReader(": heartbeat\n\n"+stageChatRole+emptyTool), &stageAfterRead{
			atStart: func() { time.Sleep(65 * time.Millisecond) }, rest: strings.NewReader(stageChatFinal),
		}))
		return r, nil
	}}
	settings := &stageSettingsRepo{}
	settings.monitoring.Store(true)
	router, _ := newStageGatewayRouter("http://127.0.0.1", false, upstream, &stageSlotCache{}, stageBenchmarkUsageRepo{}, nil, settings)
	before := service.SnapshotOpenAIHTTPStages()
	w := httptest.NewRecorder()
	router.ServeHTTP(w, stageGatewayRequest(t.Context(), "/v1/chat/completions", stageFixtureKey, stageFixtureChatBody))
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	after := service.SnapshotOpenAIHTTPStages()
	require.EqualValues(t, 1, chatStageDelta(before, after, "upstream_first_effective_output"))
	fastSamples := func(s service.OpenAIHTTPStageSnapshot) (n uint64) {
		for _, series := range s.Series {
			if series.Ingress != "chat_completions" || series.UpstreamProtocol != "chat_http" || series.ClientMode != "stream" || series.RequestBody != "le_16_kib" || series.Stage != "upstream_first_effective_output" || series.Outcome != "success" {
				continue
			}
			for i, upper := range s.BucketUpperMs {
				if upper <= 50 {
					n += series.Counts[i]
				}
			}
		}
		return n
	}
	require.Equal(t, fastSamples(before), fastSamples(after), "heartbeat, role or empty tool skeleton was counted before actual output")
}

func TestOpenAIHTTPStagesCanceledDoesNotInventReleaseSample(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	upstream := stageFuncUpstream{respond: func(*http.Request, int64) (*http.Response, error) {
		r := stageFixtureUpstreamResponse(http.StatusOK, "text/event-stream", "")
		// Keep delivering the already generated usage and terminal frame after
		// cancellation so a premature terminal-based release sample is observable.
		r.Body = io.NopCloser(io.MultiReader(strings.NewReader(stageChatRole), &stageAfterRead{
			atStart: cancel, rest: strings.NewReader(stageChatFinal),
		}))
		return r, nil
	}}
	settings := &stageSettingsRepo{}
	settings.monitoring.Store(true)
	usage := &stageUsageRepo{entered: make(chan service.UsageLog, 2)}
	slots := &stageSlotCache{}
	router, _ := newStageGatewayRouter("http://127.0.0.1", false, upstream, slots, usage, nil, settings)
	before := service.SnapshotOpenAIHTTPStages()
	w := httptest.NewRecorder()
	router.ServeHTTP(w, stageGatewayRequest(ctx, "/v1/chat/completions", stageFixtureKey, stageFixtureChatBody))
	require.ErrorIs(t, ctx.Err(), context.Canceled)
	require.Eventually(t, func() bool {
		slots.mu.Lock()
		defer slots.mu.Unlock()
		return slots.userReleases == 1 && slots.accountReleases == 1
	}, time.Second, 5*time.Millisecond)
	slots.assertReleased(t, 1)
	row := stageAwait(t, usage.entered, "generated usage lost after cancellation")
	require.Equal(t, 11, row.InputTokens)
	require.Equal(t, 4, row.OutputTokens)
	after := service.SnapshotOpenAIHTTPStages()
	for _, phase := range []string{"terminal_to_user_release", "terminal_to_account_release"} {
		for _, outcome := range []string{"success", "failure"} {
			require.Equal(t, stageSamples(before, "chat_completions", "chat_http", "stream", "le_16_kib", phase, outcome),
				stageSamples(after, "chat_completions", "chat_http", "stream", "le_16_kib", phase, outcome), phase+"/"+outcome)
		}
	}
	require.EqualValues(t, 1, stageSamples(after, "chat_completions", "chat_http", "stream", "le_16_kib", "upstream_exchange", "failure")-
		stageSamples(before, "chat_completions", "chat_http", "stream", "le_16_kib", "upstream_exchange", "failure"))
}

func TestOpenAIHTTPStagesAccountSwitchHasSeparateAttempts(t *testing.T) {
	var ids []int64
	upstream := stageFuncUpstream{respond: func(_ *http.Request, id int64) (*http.Response, error) {
		ids = append(ids, id)
		if len(ids) == 1 {
			return stageFixtureUpstreamResponse(http.StatusServiceUnavailable, "application/json", `{"error":{"message":"fixture unavailable"}}`), nil
		}
		return stageFixtureUpstreamResponse(http.StatusOK, "text/event-stream", stageChatRole+stageChatFinal), nil
	}}
	settings := &stageSettingsRepo{}
	settings.monitoring.Store(true)
	usage := &stageUsageRepo{entered: make(chan service.UsageLog, 3)}
	slots := &stageSlotCache{}
	router, _ := newStageGatewayRouter("http://127.0.0.1", false, upstream, slots, usage, nil, settings, func(_ *service.Group, accounts *compositeDispatchAccountRepo) {
		second := accounts.accounts[0]
		second.ID++
		second.Priority++
		accounts.accounts = append(accounts.accounts, second)
	})
	before := service.SnapshotOpenAIHTTPStages()
	w := httptest.NewRecorder()
	router.ServeHTTP(w, stageGatewayRequest(t.Context(), "/v1/chat/completions", stageFixtureKey, stageFixtureChatBody))
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	require.Len(t, ids, 2)
	require.NotEqual(t, ids[0], ids[1], "retry did not switch account")
	require.Len(t, usage.entered, 1)
	slots.mu.Lock()
	defer slots.mu.Unlock()
	require.Equal(t, 2, slots.accountReleases)
	require.Equal(t, 1, slots.userReleases)
	after := service.SnapshotOpenAIHTTPStages()
	require.EqualValues(t, 1, stageSamples(after, "chat_completions", "chat_http", "stream", "le_16_kib", "upstream_exchange", "failure")-
		stageSamples(before, "chat_completions", "chat_http", "stream", "le_16_kib", "upstream_exchange", "failure"))
	require.EqualValues(t, 1, chatStageDelta(before, after, "upstream_exchange"))
	require.EqualValues(t, 1, chatStageDelta(before, after, "upstream_first_effective_output"))
	require.EqualValues(t, 1, chatStageDelta(before, after, "terminal_to_account_release"))
	require.EqualValues(t, 1, chatStageDelta(before, after, "settlement"))
}

func TestOpenAIHTTPStagesIngressWithoutOpenAIHandler(t *testing.T) {
	settings := &stageSettingsRepo{}
	settings.monitoring.Store(true)
	_, ops := newStageGatewayRouter("http://127.0.0.1", false, nil, &stageSlotCache{}, stageBenchmarkUsageRepo{}, nil, settings)
	other := gin.New()
	other.POST("/v1/responses", middleware.ObserveOpenAIHTTPStages(func(c *gin.Context) {
		service.OpenAIHTTPStagesFromGin(c).FinishAuthentication()
		c.Next()
	}, ops), func(c *gin.Context) { c.Status(http.StatusOK) })
	before := service.SnapshotOpenAIHTTPStages()
	w := httptest.NewRecorder()
	other.ServeHTTP(w, stageGatewayRequest(t.Context(), "/v1/responses", stageFixtureKey, stageResponsesRequest))
	require.Equal(t, http.StatusOK, w.Code)
	after := service.SnapshotOpenAIHTTPStages()
	require.EqualValues(t, 1, stageSamples(after, "responses", "unknown", "unknown", "unknown", "authentication", "success")-
		stageSamples(before, "responses", "unknown", "unknown", "unknown", "authentication", "success"))
	for _, phase := range []string{"upstream_exchange", "upstream_first_effective_output", "settlement"} {
		for _, s := range after.Series {
			if s.Ingress == "responses" && s.Stage == phase {
				require.Equal(t, stageSamples(before, s.Ingress, s.UpstreamProtocol, s.ClientMode, s.RequestBody, s.Stage, s.Outcome), s.Count, phase)
			}
		}
	}
}
