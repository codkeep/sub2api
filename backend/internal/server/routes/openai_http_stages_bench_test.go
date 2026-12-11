//go:build unit

package routes

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/Wei-Shaw/sub2api/internal/pkg/logger"
	"github.com/Wei-Shaw/sub2api/internal/service"
)

type stageBenchmarkUsageRepo struct{ service.UsageLogRepository }

func (stageBenchmarkUsageRepo) Create(context.Context, *service.UsageLog) (bool, error) {
	return true, nil
}

// The A/B control bypasses this new collector at its entry point with a
// test-only go -overlay, leaving legacy Ops enabled in both binaries.
func BenchmarkOpenAIHTTPStagesGatewayRoute(b *testing.B) {
	logger.InitBootstrap()
	level := logger.CurrentLevel()
	if err := logger.SetLevel("error"); err != nil {
		b.Fatal(err)
	}
	b.Cleanup(func() { _ = logger.SetLevel(level) })
	const chatPath = "/v1/chat/completions"
	const responsesPath = "/v1/responses"
	const textChunk = "data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"word\"}}]}\n\n"
	for _, tc := range []struct {
		name, ingress, wire, body, contentType, reply string
		responses                                     bool
	}{
		{"chat_stream_short", chatPath, chatPath, stageFixtureChatBody, "text/event-stream", stageChatRole + stageChatFinal, false},
		{"chat_stream_256_chunks", chatPath, chatPath, stageFixtureChatBody, "text/event-stream", stageChatRole + strings.Repeat(textChunk, 255) + stageChatFinal, false},
		{"chat_buffered", chatPath, chatPath, stageChatBufferedRequest, "application/json", stageChatBufferedResponse, false},
		{"responses_stream_short", responsesPath, responsesPath, stageResponsesRequest, "text/event-stream", stageResponsesSSE, true},
		{"chat_to_responses_stream", chatPath, responsesPath, stageFixtureChatBody, "text/event-stream", stageResponsesSSE, true},
	} {
		b.Run(tc.name, func(b *testing.B) {
			upstream := stageFuncUpstream{respond: func(req *http.Request, _ int64) (*http.Response, error) {
				if req.URL.Path != tc.wire {
					b.Fatalf("unexpected upstream path %s, want %s", req.URL.Path, tc.wire)
				}
				return stageFixtureUpstreamResponse(http.StatusOK, tc.contentType, tc.reply), nil
			}}
			settings := &stageSettingsRepo{}
			settings.monitoring.Store(true)
			router, _ := newStageGatewayRouter("http://127.0.0.1", tc.responses, upstream, &stageSlotCache{}, stageBenchmarkUsageRepo{}, nil, settings)
			ctx := b.Context()
			b.ReportAllocs()
			for b.Loop() {
				w := httptest.NewRecorder()
				router.ServeHTTP(w, stageGatewayRequest(ctx, tc.ingress, stageFixtureKey, tc.body))
				if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), "hello") {
					b.Fatalf("unexpected response: %d %s", w.Code, w.Body.String())
				}
			}
		})
	}
}
