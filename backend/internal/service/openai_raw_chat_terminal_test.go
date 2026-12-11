package service

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
)

const rawChatRoleFrame = `data: {"id":"chatcmpl_fixture","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}` + "\n\n"
const rawChatTextFrame = `data: {"choices":[{"index":0,"delta":{"content":"hello"}}]}` + "\n\n"
const rawChatFinishFrame = `data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}` + "\n\n"
const rawChatUsageFrame = `data: {"choices":[],"usage":{"prompt_tokens":11,"completion_tokens":4,"total_tokens":15}}` + "\n\n"

func TestRawChatSSETerminalFrameAndFirstOutput(t *testing.T) {
	reader, writer := io.Pipe()
	defer reader.Close()
	defer writer.Close()
	svc := &OpenAIGatewayService{cfg: structuredInputRetryTestConfig()}
	account := structuredInputRetryTestAccount()
	rec := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(rec)
	c.Request = httptest.NewRequest(http.MethodPost, "/v1/chat/completions", nil)
	resp := &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"text/event-stream"}}, Body: reader}
	type outcome struct {
		result *OpenAIForwardResult
		err    error
	}
	finished := make(chan outcome, 1)
	start := time.Now()
	go func() {
		result, err := svc.streamRawChatCompletions(c, resp, account, "gpt-test", "gpt-test", "gpt-test", nil, nil, start, 64)
		finished <- outcome{result, err}
	}()
	_, err := io.WriteString(writer, ": heartbeat\n\n"+rawChatRoleFrame)
	require.NoError(t, err)
	// The fake upstream deliberately delays content after the role frame.
	time.Sleep(40 * time.Millisecond)
	contentEarliestMs := int(time.Since(start).Milliseconds())
	_, err = io.WriteString(writer, rawChatTextFrame+rawChatFinishFrame+rawChatUsageFrame+"data: [DONE]\n")
	require.NoError(t, err)
	select {
	case got := <-finished:
		t.Fatalf("stream returned before the terminal frame's blank line: %+v", got)
	case <-time.After(10 * time.Millisecond):
	}
	_, err = io.WriteString(writer, "\n")
	require.NoError(t, err)
	select {
	case got := <-finished:
		require.NoError(t, got.err)
		require.NotNil(t, got.result)
		require.NotNil(t, got.result.FirstTokenMs)
		require.GreaterOrEqual(t, *got.result.FirstTokenMs, contentEarliestMs)
		require.Equal(t, 11, got.result.Usage.InputTokens)
		require.Equal(t, 4, got.result.Usage.OutputTokens)
		require.True(t, rec.Flushed)
		require.Contains(t, rec.Body.String(), "data: [DONE]\n\n")
		t.Logf("first effective output: %d ms, content gated for at least %d ms; completed without upstream EOF", *got.result.FirstTokenMs, contentEarliestMs)
	case <-time.After(time.Second):
		t.Fatal("SSE forwarding waited for upstream HTTP EOF after the complete [DONE] frame")
	}
}

func TestRawChatSSEEffectiveOutputKinds(t *testing.T) {
	for _, tc := range []struct {
		name, payload string
		want          bool
	}{
		{"role-heartbeat-usage-finish", ": no output\n\n" + rawChatRoleFrame + rawChatFinishFrame + rawChatUsageFrame, false},
		{"later-choice-text", `data: {"choices":[{"delta":{"content":""}},{"delta":{"content":" "}}]}` + "\n\n", true},
		{"reasoning", `data: {"choices":[{"delta":{"reasoning_content":"thinking"}}]}` + "\n\n", true},
		{"tool-metadata-only", `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"","function":{"name":"","arguments":""}}]}}]}` + "\n\n", false},
		{"tool-fragment", `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{"}}]}}]}` + "\n\n", true},
		{"legacy-function", `data: {"choices":[{"delta":{"function_call":{"name":"lookup"}}}]}` + "\n\n", true},
		{"refusal", `data: {"choices":[{"delta":{"refusal":"not available"}}]}` + "\n\n", true},
		{"audio", `data: {"choices":[{"delta":{"audio":{"data":"Zg=="}}}]}` + "\n\n", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c, _ := gin.CreateTestContext(httptest.NewRecorder())
			c.Request = httptest.NewRequest(http.MethodPost, "/v1/chat/completions", nil)
			svc := &OpenAIGatewayService{cfg: structuredInputRetryTestConfig()}
			body := io.NopCloser(strings.NewReader(tc.payload + "data: [DONE]\n\n"))
			defer body.Close()
			resp := &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"text/event-stream"}}, Body: body}
			got, err := svc.streamRawChatCompletions(c, resp, structuredInputRetryTestAccount(), "gpt-test", "gpt-test", "gpt-test", nil, nil, time.Now(), 64)
			require.NoError(t, err)
			require.Equal(t, tc.want, got.FirstTokenMs != nil)
		})
	}
}

func BenchmarkRawChatSSEForward(b *testing.B) {
	gin.SetMode(gin.TestMode)
	svc := &OpenAIGatewayService{cfg: structuredInputRetryTestConfig()}
	account := structuredInputRetryTestAccount()
	for _, stream := range []struct{ name, body string }{
		{"short", rawChatRoleFrame + rawChatTextFrame + rawChatFinishFrame + rawChatUsageFrame + "data: [DONE]\n\n"},
		{"256-chunks", rawChatRoleFrame + strings.Repeat(rawChatTextFrame, 256) + rawChatFinishFrame + rawChatUsageFrame + "data: [DONE]\n\n"},
	} {
		b.Run(stream.name, func(b *testing.B) {
			b.ReportAllocs()
			for b.Loop() {
				c, _ := gin.CreateTestContext(httptest.NewRecorder())
				c.Request = httptest.NewRequest(http.MethodPost, "/v1/chat/completions", nil)
				resp := &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"text/event-stream"}}, Body: io.NopCloser(strings.NewReader(stream.body))}
				if _, err := svc.streamRawChatCompletions(c, resp, account, "gpt-test", "gpt-test", "gpt-test", nil, nil, time.Now(), 64); err != nil {
					b.Fatal(err)
				}
			}
		})
	}
}
