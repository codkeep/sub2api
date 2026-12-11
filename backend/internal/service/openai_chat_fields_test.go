//go:build unit

package service

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/Wei-Shaw/sub2api/internal/pkg/openai_compat"
	"github.com/stretchr/testify/require"
)

func TestParseOpenAIChatFields(t *testing.T) {
	for _, tc := range []struct {
		name, body, native, badParam string
		choices                      int64
	}{
		{name: "omitted", body: `{"messages":[{"content":{"n":2,"stop":"x"}}]}`},
		{name: "defaults", body: `{"n":1,"stop":[],"messages":[]}`, choices: 1},
		{name: "null", body: `{"n":null,"stop":null,"input":"hi"}`},
		{name: "n", body: `{"n":2,"messages":[]}`, native: "n", choices: 2},
		{name: "stop_string", body: `{"stop":"###","messages":[]}`, native: "stop"},
		{name: "stop_array", body: `{"stop":["END","###"],"messages":[]}`, native: "stop"},
		{name: "escaped", body: `{"\u006e":3,"\u0073top":["END"],"messages":[]}`, native: "n", choices: 3},
		{name: "duplicate_n", body: `{"n":1,"n":2}`, badParam: "n"},
		{name: "duplicate_escaped_n", body: `{"\u006E":1,"n":2}`, badParam: "n"},
		{name: "duplicate_escaped_stop", body: `{"stop":null,"st\u006fp":"x"}`, badParam: "stop"},
		{name: "zero", body: `{"n":0}`, badParam: "n"},
		{name: "negative", body: `{"n":-1}`, badParam: "n"},
		{name: "fractional", body: `{"n":1.5}`, badParam: "n"},
		{name: "string", body: `{"n":"2"}`, badParam: "n"},
		{name: "overflow", body: `{"n":9223372036854775808}`, badParam: "n"},
		{name: "invalid_stop", body: `{"stop":true}`, badParam: "stop"},
		{name: "empty_stop", body: `{"stop":""}`, badParam: "stop"},
		{name: "invalid_stop_element", body: `{"stop":["x",0]}`, badParam: "stop"},
		{name: "literal_escape_in_nested_text", body: `{"messages":[{"content":"\\u006e"}]}`},
		{name: "responses_shape_n", body: `{"input":"hi","n":2}`, badParam: "n"},
		{name: "responses_shape_stop", body: `{"input":"hi","stop":"x"}`, badParam: "stop"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			fields, err := ParseOpenAIChatFields([]byte(tc.body))
			if tc.badParam != "" {
				require.NotNil(t, err)
				require.Equal(t, tc.badParam, err.Param)
				if strings.HasPrefix(tc.name, "responses_shape") {
					require.Equal(t, "unsupported_parameter", err.Code)
				} else {
					require.Equal(t, "invalid_value", err.Code)
				}
				return
			}
			require.Nil(t, err)
			require.Equal(t, tc.native, fields.nativeParam())
			require.Equal(t, tc.choices, fields.OutputChoices())
			require.Equal(t, tc.native != "", fields.RequiresNativeProtocol())
		})
	}
}

func chatFieldsAccount(id, groupID int64, native bool) Account {
	return Account{
		ID: id, GroupIDs: []int64{groupID}, Platform: PlatformOpenAI, Type: AccountTypeAPIKey,
		Status: StatusActive, Schedulable: true, Concurrency: 1, Priority: int(id),
		Extra: map[string]any{openai_compat.ExtraKeyResponsesSupported: !native},
	}
}

func TestOpenAIChatFieldsSchedulersSkipStickyBridge(t *testing.T) {
	for _, mode := range []string{"legacy", "advanced"} {
		for _, body := range []string{`{"n":2}`, `{"stop":"END"}`} {
			t.Run(fmt.Sprintf("%s/%s", mode, body), func(t *testing.T) {
				ctx := t.Context()
				groupID := int64(78100)
				bridge, native := chatFieldsAccount(78101, groupID, false), chatFieldsAccount(78102, groupID, true)
				cache := &schedulerTestGatewayCache{}
				const session = "chat-fields-sticky"
				require.NoError(t, cache.SetSessionAccountID(ctx, groupID, session, bridge.ID, time.Hour))
				var acquired []int64
				svc := &OpenAIGatewayService{
					accountRepo: schedulerTestOpenAIAccountRepo{accounts: []Account{bridge, native}},
					cfg:         newSchedulerTestSubscriptionPriorityConfig(), cache: cache,
					concurrencyService: NewConcurrencyService(schedulerTestConcurrencyCache{acquiredIDs: &acquired}),
				}
				// The runtime settings cache is process-wide. Set both modes
				// explicitly instead of inheriting a preceding test's value.
				svc.rateLimitService = newOpenAIAdvancedSchedulerRateLimitService(fmt.Sprint(mode == "advanced"))
				t.Cleanup(resetOpenAIAdvancedSchedulerSettingCacheForTest)
				require.Equal(t, mode == "advanced", svc.getOpenAIAccountScheduler(ctx) != nil)
				fields, parseErr := ParseOpenAIChatFields([]byte(body))
				require.Nil(t, parseErr)
				ctx = svc.WithOpenAIChatFieldRequirements(ctx, &groupID, fields)
				selection, _, err := svc.SelectAccountWithSchedulerForCapability(ctx, &groupID, "", session, "gpt-4o", nil, OpenAIUpstreamTransportAny, OpenAIEndpointCapabilityChatCompletions, false, false, true, PlatformOpenAI)
				require.NoError(t, err)
				require.NotNil(t, selection)
				require.NotNil(t, selection.Account)
				require.Equal(t, native.ID, selection.Account.ID)
				require.Equal(t, []int64{native.ID}, acquired)
				if selection.ReleaseFunc != nil {
					selection.ReleaseFunc()
				}
			})
		}
	}
}

func TestOpenAIChatFieldsCatalogSelectionIsReadOnlyAndExpires(t *testing.T) {
	account := commandCodeTestAccount(78103)
	base := fmt.Sprintf("http://catalog-%d.example/provider/v1", time.Now().UnixNano())
	account.Credentials["api_base_urls"] = map[string]any{APIProtocolChatCompletions: base}
	account.Credentials["model_mapping"] = map[string]any{"public": "mapped-model"}
	upstream := &commandCodeAlphaUpstream{}
	svc := &OpenAIGatewayService{cfg: rawChatCompletionsTestConfig(), httpUpstream: upstream}
	ctx := svc.WithOpenAIChatFieldRequirements(t.Context(), nil, OpenAIChatFields{outputChoices: 2})
	for range 12 {
		require.False(t, openAIChatAccountFieldsBlocked(ctx, account, "public"), "cold directory is not evidence of a bridge")
	}
	key := modelProtocolCatalogKey(account, buildOpenAIModelsURL(base))
	models := map[string][]string{"mapped-model": {APIProtocolResponses}}
	upstreamModelProtocols.store(key, models, nil, time.Now())
	require.True(t, openAIChatAccountFieldsBlocked(ctx, account, "public"), "check the account-mapped model, not the public alias")
	upstreamModelProtocols.store(key, models, nil, time.Now().Add(-modelProtocolCatalogTTL-time.Minute))
	require.False(t, openAIChatAccountFieldsBlocked(ctx, account, "public"), "an expired negative would block future refreshes")
	upstream.mu.Lock()
	defer upstream.mu.Unlock()
	require.Empty(t, upstream.requests, "candidate scans must not fetch catalogs")
}

type chatFieldsAvailabilityRepo struct {
	schedulerTestOpenAIAccountRepo
	calls int
	err   error
}

func (r *chatFieldsAvailabilityRepo) ListModelAvailabilityCandidates(ctx context.Context, groupID *int64, platforms []string, includeGrouped bool) ([]Account, error) {
	r.calls++
	if r.err != nil {
		return nil, r.err
	}
	return r.schedulerTestOpenAIAccountRepo.ListModelAvailabilityCandidates(ctx, groupID, platforms, includeGrouped)
}

func TestOpenAIChatFieldsDiagnosisDistinguishesCapacity(t *testing.T) {
	groupID := int64(78100)
	bridge, native := chatFieldsAccount(78101, groupID, false), chatFieldsAccount(78102, groupID, true)
	cooldown := time.Now().Add(45 * time.Second)
	native.RateLimitResetAt = &cooldown
	for _, tc := range []struct {
		name       string
		accounts   []Account
		err        error
		bridgeOnly bool
		retryAfter bool
		calls      int
	}{
		{name: "bridge_only_cached", accounts: []Account{bridge}, bridgeOnly: true, calls: 1},
		{name: "native_cooling", accounts: []Account{bridge, native}, retryAfter: true, calls: 1},
		{name: "empty", calls: 1},
		{name: "query_failure_not_cached", err: errors.New("fixture database unavailable"), calls: 2},
	} {
		t.Run(tc.name, func(t *testing.T) {
			repo := &chatFieldsAvailabilityRepo{schedulerTestOpenAIAccountRepo: schedulerTestOpenAIAccountRepo{accounts: tc.accounts}, err: tc.err}
			svc := &OpenAIGatewayService{accountRepo: repo, cfg: rawChatCompletionsTestConfig()}
			for range 2 {
				diagnosis, field := svc.DiagnoseOpenAIChatAvailability(t.Context(), &groupID, "gpt-4o", PlatformOpenAI, OpenAIChatFields{stopSequences: true})
				require.Equal(t, tc.bridgeOnly, field != nil)
				require.Equal(t, tc.retryAfter, diagnosis.RetryAfterSeconds > 0)
				if field != nil {
					require.Equal(t, "stop", field.Param)
				}
			}
			require.Equal(t, tc.calls, repo.calls)
			// A Chat rejection must not contaminate generic model availability.
			diagnosis := svc.DiagnoseModelAvailabilityForPlatform(t.Context(), &groupID, "gpt-4o", PlatformOpenAI)
			require.False(t, diagnosis.chatBridgeOnly)
			require.Equal(t, tc.calls+1, repo.calls)
		})
	}
}

func TestOpenAIChatFieldsInflightReservesOnlyExtraOutput(t *testing.T) {
	svc := newInflightEstimateGateway(t, nil)
	const model = "gpt-5.4"
	pricing, err := svc.billingService.GetModelPricing(model)
	require.NoError(t, err)
	key := &APIKey{User: &User{ID: 78100}}
	for _, n := range []int64{0, 1, 3} {
		req := InflightEstimateRequest{Model: model, BodyBytes: 400, MaxTokens: 200, OutputChoices: n, Kind: InflightEstimateToken}
		got, ok := svc.EstimateInflightReservation(t.Context(), key, req)
		require.True(t, ok)
		wantN := n
		if wantN == 0 {
			wantN = 1
		}
		require.InDelta(t, 100*pricing.InputPricePerToken+200*float64(wantN)*pricing.OutputPricePerToken, got, 1e-12)
	}
}

var benchOpenAIChatFields OpenAIChatFields

func BenchmarkParseOpenAIChatFields(b *testing.B) {
	for _, size := range []int{512, 512 << 10, 2 << 20} {
		for _, tail := range []struct{ name, value string }{
			{"default", ""}, {"parameters", `,"n":2,"stop":["END"]`},
		} {
			b.Run(fmt.Sprintf("%s_%d", tail.name, size), func(b *testing.B) {
				body := []byte(`{"model":"gpt-4o","messages":[{"role":"user","content":"` + strings.Repeat("a", size) + `"}]` + tail.value + `}`)
				b.ReportAllocs()
				for b.Loop() {
					fields, err := ParseOpenAIChatFields(body)
					if err != nil {
						b.Fatal(err)
					}
					benchOpenAIChatFields = fields
				}
			})
		}
	}
}
