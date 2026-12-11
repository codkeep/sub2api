//go:build unit

package routes

import (
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/Wei-Shaw/sub2api/internal/pkg/openai_compat"
	"github.com/Wei-Shaw/sub2api/internal/service"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"
)

const oa04ChatPath = "/v1/chat/completions"
const oa04BodyPrefix = `{"model":"gpt-4o","messages":[{"role":"user","content":"hi"}]`
const oa04ChoicesJSON = `{"id":"chatcmpl_two","object":"chat.completion","model":"gpt-4o","choices":[{"index":0,"message":{"role":"assistant","content":"one"},"finish_reason":"stop"},{"index":1,"message":{"role":"assistant","content":"two"},"finish_reason":"stop"}],"usage":{"prompt_tokens":11,"completion_tokens":9,"total_tokens":20}}`
const oa04ChoicesSSE = `data: {"id":"chatcmpl_two","model":"gpt-4o","choices":[{"index":0,"delta":{"content":"one"},"finish_reason":null}]}` + "\n\n" +
	`data: {"id":"chatcmpl_two","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}` + "\n\n" +
	`data: {"id":"chatcmpl_two","choices":[{"index":1,"delta":{"content":"two"},"finish_reason":null}]}` + "\n\n" +
	`data: {"id":"chatcmpl_two","choices":[{"index":1,"delta":{},"finish_reason":"stop"}]}` + "\n\n" +
	`data: {"choices":[],"usage":{"prompt_tokens":11,"completion_tokens":9,"total_tokens":20}}` + "\n\n" + "data: [DONE]\n\n"

func addOA04NativePeer(accounts *compositeDispatchAccountRepo, cooldown *time.Time) int64 {
	peer := accounts.accounts[0]
	peer.ID++
	peer.Priority++
	peer.Extra = map[string]any{openai_compat.ExtraKeyResponsesSupported: false}
	peer.RateLimitResetAt = cooldown
	accounts.accounts = append(accounts.accounts, peer)
	return peer.ID
}

func TestOpenAIChatFieldsNativeChoicesAndAggregateUsage(t *testing.T) {
	for _, stream := range []bool{false, true} {
		t.Run(fmt.Sprintf("stream=%t", stream), func(t *testing.T) {
			var nativeID int64
			var attempted []int64
			upstream := stageFuncUpstream{respond: func(req *http.Request, id int64) (*http.Response, error) {
				attempted = append(attempted, id)
				require.Equal(t, oa04ChatPath, req.URL.Path)
				body, err := io.ReadAll(req.Body)
				require.NoError(t, err)
				require.EqualValues(t, 2, gjson.GetBytes(body, "n").Int())
				require.JSONEq(t, `["END","###"]`, gjson.GetBytes(body, "stop").Raw)
				if stream {
					return stageFixtureUpstreamResponse(http.StatusOK, "text/event-stream", oa04ChoicesSSE), nil
				}
				return stageFixtureUpstreamResponse(http.StatusOK, "application/json", oa04ChoicesJSON), nil
			}}
			usage := &stageUsageRepo{entered: make(chan service.UsageLog, 4)}
			slots := &stageSlotCache{}
			router, _ := newStageGatewayRouter("http://127.0.0.1", true, upstream, slots, usage, nil, &stageSettingsRepo{}, func(_ *service.Group, repo *compositeDispatchAccountRepo) {
				nativeID = addOA04NativePeer(repo, nil)
			})
			body := oa04BodyPrefix + fmt.Sprintf(`,"n":2,"stop":["END","###"],"stream":%t}`, stream)
			if stream {
				body = strings.TrimSuffix(body, "}") + `,"stream_options":{"include_usage":true}}`
			}
			w := httptest.NewRecorder()
			router.ServeHTTP(w, stageGatewayRequest(t.Context(), oa04ChatPath, stageFixtureKey, body))
			require.Equal(t, http.StatusOK, w.Code, w.Body.String())
			require.Equal(t, []int64{nativeID}, attempted)
			if stream {
				require.Contains(t, w.Body.String(), `"index":0`)
				require.Contains(t, w.Body.String(), `"index":1`)
				require.Contains(t, w.Body.String(), `"content":"one"`)
				require.Contains(t, w.Body.String(), `"content":"two"`)
				require.Equal(t, 1, strings.Count(w.Body.String(), "data: [DONE]"))
				require.Equal(t, 1, strings.Count(w.Body.String(), `"completion_tokens":9`))
			} else {
				require.Len(t, gjson.Get(w.Body.String(), "choices").Array(), 2)
				require.EqualValues(t, 9, gjson.Get(w.Body.String(), "usage.completion_tokens").Int())
			}
			require.Len(t, usage.entered, 1)
			row := <-usage.entered
			require.Equal(t, nativeID, row.AccountID)
			require.Equal(t, 11, row.InputTokens)
			require.Equal(t, 9, row.OutputTokens)
			slots.assertReleased(t, 1)
		})
	}
}

func TestOpenAIChatFieldsBridgeErrorsAndDefaultCompatibility(t *testing.T) {
	for _, tc := range []struct {
		name, body, param, code string
		status, calls           int
	}{
		{"only_bridge_n", oa04BodyPrefix + `,"n":2}`, "n", "unsupported_parameter", 400, 0},
		{"escaped_n_with_bom_and_lenient_body", "\ufeff" + strings.Replace(oa04BodyPrefix, "hi", "hi\nthere", 1) + `,"\u006e":2}`, "n", "unsupported_parameter", 400, 0},
		{"escaped_stop", oa04BodyPrefix + `,"\u0073top":"END"}`, "stop", "unsupported_parameter", 400, 0},
		{"only_bridge_stop", oa04BodyPrefix + `,"stop":"END","stream":true}`, "stop", "unsupported_parameter", 400, 0},
		{"invalid_before_admission", oa04BodyPrefix + `,"n":0}`, "n", "invalid_value", 400, 0},
		{"ambiguous_stop", oa04BodyPrefix + `,"\u0073top":null,"stop":"END"}`, "stop", "invalid_value", 400, 0},
		{"responses_shape_rejects_real_requirement", `{"model":"gpt-4o","input":"hi","stop":["END"]}`, "stop", "unsupported_parameter", 400, 0},
		{"ordinary_chat_bridge", stageFixtureChatBody, "", "", 200, 1},
		{"default_fields_still_bridge", oa04BodyPrefix + `,"n":1,"stop":[],"stream":true}`, "", "", 200, 1},
		{"responses_shape_defaults_removed", `{"model":"gpt-4o","input":"hi","stream":true,"n":null,"stop":[]}`, "", "", 200, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			calls := 0
			upstream := stageFuncUpstream{respond: func(req *http.Request, _ int64) (*http.Response, error) {
				calls++
				require.Equal(t, "/v1/responses", req.URL.Path)
				body, err := io.ReadAll(req.Body)
				require.NoError(t, err)
				require.False(t, gjson.GetBytes(body, "n").Exists())
				require.False(t, gjson.GetBytes(body, "stop").Exists())
				return stageFixtureUpstreamResponse(http.StatusOK, "text/event-stream", stageResponsesSSE), nil
			}}
			slots := &stageSlotCache{}
			usage := &stageUsageRepo{entered: make(chan service.UsageLog, 2)}
			router, _ := newStageGatewayRouter("http://127.0.0.1", true, upstream, slots, usage, nil, &stageSettingsRepo{})
			w := httptest.NewRecorder()
			router.ServeHTTP(w, stageGatewayRequest(t.Context(), oa04ChatPath, stageFixtureKey, tc.body))
			require.Equal(t, tc.status, w.Code, w.Body.String())
			require.Equal(t, tc.calls, calls)
			require.Len(t, usage.entered, tc.calls)
			if tc.param != "" {
				require.Equal(t, "invalid_request_error", gjson.Get(w.Body.String(), "error.type").String())
				require.Equal(t, tc.param, gjson.Get(w.Body.String(), "error.param").String())
				require.Equal(t, tc.code, gjson.Get(w.Body.String(), "error.code").String())
				require.Zero(t, slots.accountReleases)
				if tc.code == "invalid_value" {
					require.Zero(t, slots.userReleases)
				}
			}
		})
	}
}

func TestOpenAIChatFieldsNativeCoolingAndUpstreamRateLimit(t *testing.T) {
	for _, cooling := range []bool{false, true} {
		t.Run(fmt.Sprintf("cooling=%t", cooling), func(t *testing.T) {
			var nativeID int64
			var attempted []int64
			upstream := stageFuncUpstream{respond: func(req *http.Request, id int64) (*http.Response, error) {
				attempted = append(attempted, id)
				require.Equal(t, oa04ChatPath, req.URL.Path)
				resp := stageFixtureUpstreamResponse(http.StatusTooManyRequests, "application/json", `{"error":{"message":"fixture limit"}}`)
				resp.Header.Set("Retry-After", "19")
				return resp, nil
			}}
			usage := &stageUsageRepo{entered: make(chan service.UsageLog, 2)}
			router, _ := newStageGatewayRouter("http://127.0.0.1", true, upstream, &stageSlotCache{}, usage, nil, &stageSettingsRepo{}, func(_ *service.Group, repo *compositeDispatchAccountRepo) {
				var until *time.Time
				if cooling {
					reset := time.Now().Add(time.Minute)
					until = &reset
				}
				nativeID = addOA04NativePeer(repo, until)
			})
			w := httptest.NewRecorder()
			router.ServeHTTP(w, stageGatewayRequest(t.Context(), oa04ChatPath, stageFixtureKey, oa04BodyPrefix+`,"n":2}`))
			if cooling {
				require.Equal(t, http.StatusServiceUnavailable, w.Code, w.Body.String())
				require.Empty(t, attempted)
			} else {
				require.Equal(t, http.StatusTooManyRequests, w.Code, w.Body.String())
				require.Equal(t, []int64{nativeID}, attempted)
			}
			require.NotEmpty(t, w.Header().Get("Retry-After"))
			require.False(t, gjson.Get(w.Body.String(), "error.param").Exists())
			require.Empty(t, usage.entered)
		})
	}
}

func TestOpenAIChatFieldsColdCatalogReselectsWithoutFailedGeneration(t *testing.T) {
	base := fmt.Sprintf("http://127.0.0.1/oa04-cold-%d/v1", time.Now().UnixNano())
	observed := make(chan string, 8)
	upstream := stageFuncUpstream{respond: func(req *http.Request, id int64) (*http.Response, error) {
		path := req.URL.Path
		observed <- fmt.Sprintf("%d:%s %s", id, req.Method, path[strings.Index(path, "/v1/"):])
		if strings.HasSuffix(path, "/models") {
			return stageFixtureUpstreamResponse(http.StatusOK, "application/json", `{"data":[{"id":"gpt-4o","supported_endpoints":["/responses"]}]}`), nil
		}
		return stageFixtureUpstreamResponse(http.StatusOK, "application/json", oa04ChoicesJSON), nil
	}}
	usage := &stageUsageRepo{entered: make(chan service.UsageLog, 4)}
	slots := &stageSlotCache{}
	settings := &stageSettingsRepo{}
	settings.monitoring.Store(true)
	var coldID, nativeID int64
	router, _ := newStageGatewayRouter(base, true, upstream, slots, usage, nil, settings, func(group *service.Group, repo *compositeDispatchAccountRepo) {
		group.Platform = service.PlatformCommandCode
		cold := repo.accounts[0]
		cold.Platform = service.PlatformCommandCode
		cold.Credentials = map[string]any{
			"api_key": "fixture-upstream-key", "api_protocol": service.APIProtocolAdaptive,
			"api_base_urls": map[string]any{service.APIProtocolChatCompletions: base, service.APIProtocolResponses: base},
		}
		coldID = cold.ID
		native := cold
		native.ID++
		native.Priority++
		nativeID = native.ID
		native.Credentials = map[string]any{
			"api_key": "fixture-upstream-key", "api_protocol": service.APIProtocolChatCompletions,
			"api_base_urls": map[string]any{service.APIProtocolChatCompletions: base},
		}
		repo.accounts = []service.Account{cold, native}
	})
	before := service.SnapshotOpenAIHTTPStages()
	w := httptest.NewRecorder()
	router.ServeHTTP(w, stageGatewayRequest(t.Context(), oa04ChatPath, stageFixtureKey, oa04BodyPrefix+`,"n":2}`))
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	require.Len(t, observed, 2)
	require.Equal(t, fmt.Sprintf("%d:GET /v1/models", coldID), <-observed)
	require.Equal(t, fmt.Sprintf("%d:POST /v1/chat/completions", nativeID), <-observed)
	require.Len(t, usage.entered, 1)
	require.Equal(t, nativeID, (<-usage.entered).AccountID)
	require.Equal(t, 2, slots.accountReleases)
	require.Equal(t, 1, slots.userReleases)
	after := service.SnapshotOpenAIHTTPStages()
	for _, wire := range []string{"responses_http", "chat_http"} {
		require.Equal(t, stageSamples(before, "chat_completions", wire, "non_stream", "le_16_kib", "upstream_exchange", "failure"),
			stageSamples(after, "chat_completions", wire, "non_stream", "le_16_kib", "upstream_exchange", "failure"))
	}
}

func TestOpenAIChatFieldsCompositeProtocolUsesBothModelMappings(t *testing.T) {
	const requested, channelModel, bridgedModel = "gpt-5.4", "gpt-5.4-mini", "gpt-5.4-nano"
	bridge := newAttemptPolicyAccount(4338, service.PlatformCommandCode, 1, map[string]any{requested: requested, channelModel: bridgedModel})
	bridge.Credentials["api_protocol"] = service.APIProtocolAdaptive
	base := "https://commandcode-pool-fake.test/v1"
	bridge.Credentials["api_base_urls"] = map[string]any{service.APIProtocolChatCompletions: base, service.APIProtocolResponses: base}
	bridge.Credentials["protocol_rules"] = []any{
		map[string]any{"pattern": bridgedModel, "protocol": service.APIProtocolResponses},
		map[string]any{"pattern": "*", "protocol": service.APIProtocolChatCompletions},
	}
	native := newAttemptPolicyAccount(4339, service.PlatformOpenAI, 2, nil)
	native.Extra = map[string]any{openai_compat.ExtraKeyResponsesSupported: false}
	newRouter := func(upstream *attemptPolicyUpstream) http.Handler {
		return newCompositePoolAttemptPolicyRouter(t, attemptPolicyRouterInput{
			accounts: []service.Account{bridge, native}, upstream: upstream,
			channel: &service.Channel{
				ID: 1, Status: service.StatusActive, GroupIDs: []int64{attemptPolicyGroupID},
				BillingModelSource: service.BillingModelSourceRequested,
				ModelMapping:       map[string]map[string]string{service.PlatformCommandCode: {requested: channelModel}},
			},
		})
	}
	request := func(router http.Handler, suffix string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		body := `{"model":"gpt-5.4","messages":[{"role":"user","content":"hi"}]` + suffix
		router.ServeHTTP(w, stageGatewayRequest(t.Context(), oa04ChatPath, stageFixtureKey, body))
		require.Equal(t, http.StatusOK, w.Code, w.Body.String())
		return w
	}
	upstream := &attemptPolicyUpstream{}
	request(newRouter(upstream), `,"n":2,"stop":"END"}`)
	captured := upstream.snapshot()
	require.Len(t, captured, 1, "known bridge must not even load a cold catalog")
	require.Equal(t, native.ID, captured[0].accountID)
	require.Equal(t, oa04ChatPath, captured[0].path)
	require.EqualValues(t, 2, gjson.GetBytes(captured[0].body, "n").Int())
	require.Equal(t, "END", gjson.GetBytes(captured[0].body, "stop").String())

	// Positive control: absent a real requirement the higher-priority account
	// wins and its final mapped model is forwarded to Responses.
	control := &attemptPolicyUpstream{}
	request(newRouter(control), `,"metadata":{"n":2,"stop":"unrelated"}}`)
	var generation []attemptPolicyCapturedRequest
	for _, attempt := range control.snapshot() {
		if !strings.HasSuffix(attempt.path, "/models") {
			generation = append(generation, attempt)
		}
	}
	require.Len(t, generation, 1)
	require.Equal(t, bridge.ID, generation[0].accountID)
	require.Equal(t, "/v1/responses", generation[0].path)
	require.Equal(t, bridgedModel, gjson.GetBytes(generation[0].body, "model").String())
}
