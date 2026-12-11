//go:build integration

package repository

import (
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/Wei-Shaw/sub2api/internal/config"
	"github.com/Wei-Shaw/sub2api/internal/handler"
	"github.com/Wei-Shaw/sub2api/internal/pkg/openai_compat"
	"github.com/Wei-Shaw/sub2api/internal/server/middleware"
	"github.com/Wei-Shaw/sub2api/internal/server/routes"
	"github.com/Wei-Shaw/sub2api/internal/service"
	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"
)

const oaGenericModel = "gpt-5.4"
const oaGenericBody = `{"model":"gpt-5.4","messages":[{"role":"user","content":"hi"}],"max_completion_tokens":16,"n":2,"stop":["END","###"]`

type oaGenericChatOptions struct {
	bridgeOnly, cooldown, cold, channelDeny, platformDeny, fallback bool
	retryBudget                                                     time.Duration
}

// Both account platforms claim the same public model. If the production
// dispatcher picks the OpenAI-only handler instead of Gateway.ChatCompletions,
// this fixture cannot generate or settle a response.
func newOAGenericChatFixture(t *testing.T, upstreamURL string, opt oaGenericChatOptions) (*oaReceiptHTTPFixture, *service.Account) {
	t.Helper()
	ctx := t.Context()
	client := testEntClient(t)
	var effectiveGroup *service.Group
	var native *service.Account
	f := newOAReceiptHTTPFixture(t, config.OpenAISettlementEnabled, oaChatPath, false, integrationRedis, func(f *oaReceiptHTTPFixture) {
		f.cfg.Billing.InflightReservation.MaxInputTokens = 1
		f.cfg.Gateway.Scheduling.CompositeAccountRetryBudget = opt.retryBudget
		f.cfg.Gateway.Scheduling.StickySessionWaitTimeout = 3 * time.Second
		f.cfg.Gateway.Scheduling.FallbackWaitTimeout = 3 * time.Second
		f.cfg.Gateway.Scheduling.FallbackMaxWaiting = 3
		f.cfg.Gateway.MaxAccountSwitches = 3
		if opt.fallback {
			effectiveGroup = mustCreateGroup(t, client, &service.Group{Name: "oa04-effective-" + uuid.NewString(), Platform: service.PlatformComposite, RateMultiplier: 1})
			require.NoError(t, client.Group.UpdateOneID(f.group.ID).SetPlatform(service.PlatformAnthropic).SetClaudeCodeOnly(true).SetFallbackGroupID(effectiveGroup.ID).Exec(ctx))
		} else {
			effectiveGroup = f.group
			require.NoError(t, client.Group.UpdateOneID(f.group.ID).SetPlatform(service.PlatformComposite).Exec(ctx))
		}
		create := func(platform, providerModel, path string, priority int, extra map[string]any, credentials map[string]any) *service.Account {
			creds := map[string]any{"api_key": "fixture-upstream-key", "base_url": upstreamURL + path, "model_mapping": map[string]any{oaGenericModel: providerModel}}
			for k, v := range credentials {
				creds[k] = v
			}
			a := mustCreateAccount(t, client, &service.Account{Name: "oa04-" + uuid.NewString(), Platform: platform, Type: service.AccountTypeAPIKey, Concurrency: 1, Priority: priority, Credentials: creds, Extra: extra})
			mustBindAccountToGroup(t, client, a.ID, effectiveGroup.ID, priority)
			return a
		}
		create(service.PlatformAnthropic, "claude-sonnet-4-6", "/bridge", 1, nil, nil)
		create(service.PlatformOpenAI, oaGenericModel, "/responses-bridge", 2, map[string]any{openai_compat.ExtraKeyResponsesSupported: true}, nil)
		if opt.cold {
			coldBase := upstreamURL + "/cold/v1"
			create(service.PlatformCommandCode, oaGenericModel, "/cold", 3, nil, map[string]any{"api_protocol": service.APIProtocolAdaptive,
				"api_base_urls": map[string]any{service.APIProtocolChatCompletions: coldBase, service.APIProtocolResponses: coldBase}})
		}
		if !opt.bridgeOnly {
			native = create(service.PlatformOpenAI, oaGenericModel, "/native", 4, map[string]any{openai_compat.ExtraKeyResponsesSupported: false}, nil)
			if opt.cooldown {
				require.NoError(t, client.Account.UpdateOneID(native.ID).SetRateLimitResetAt(time.Now().Add(30*time.Second)).Exec(ctx))
			}
		}
		// The original fixture account must not participate, including in the
		// authenticated group on Claude Code fallback requests.
		require.NoError(t, client.Account.UpdateOneID(f.account.ID).SetSchedulable(false).Exec(ctx))
		if opt.platformDeny {
			_, err := integrationDB.ExecContext(ctx, `INSERT INTO user_platform_quotas (user_id,platform,daily_limit_usd,daily_usage_usd,daily_window_start,created_at,updated_at) VALUES ($1,$2,1,1,NOW(),NOW(),NOW())`, f.user.ID, service.PlatformOpenAI)
			require.NoError(t, err)
		}
	})
	groupRepo, userRepo := NewGroupRepository(client, integrationDB), NewUserRepository(client, integrationDB)
	acct := NewAccountRepository(client, integrationDB, nil)
	gatewayCache := NewGatewayCache(integrationRedis)
	concurrency := service.NewConcurrencyService(NewConcurrencyCache(integrationRedis, 1, 60))
	platformRepo := NewUserPlatformQuotaServiceAdapter(NewUserPlatformQuotaRepository(client))
	billing := service.NewBillingService(f.cfg, nil)
	usageRepo := NewUsageLogRepository(client, integrationDB)
	var channel *service.ChannelService
	if opt.channelDeny {
		channel = service.NewChannelService(NewChannelRepository(integrationDB), groupRepo, nil, nil, nil)
		_, err := channel.Create(ctx, &service.CreateChannelInput{Name: "oa04-restricted-" + uuid.NewString(), GroupIDs: []int64{effectiveGroup.ID}, RestrictModels: true,
			ModelPricing: []service.ChannelModelPricing{{Platform: service.PlatformAnthropic, Models: []string{oaGenericModel}, BillingMode: service.BillingModeToken}},
		})
		require.NoError(t, err)
	}
	upstream := NewHTTPUpstream(f.cfg)
	resolver := service.NewCompositeRouteResolver(nil)
	deferred := &service.DeferredService{}
	generic := service.NewGatewayService(acct, groupRepo, usageRepo, f.store, userRepo, nil, nil, gatewayCache, f.cfg, nil,
		concurrency, billing, nil, f.billing, nil, upstream, deferred, nil, nil, nil, nil, nil, nil, channel, nil, resolver, nil, platformRepo)
	openAI := service.NewOpenAIGatewayService(acct, usageRepo, f.store, userRepo, nil, nil, gatewayCache, f.cfg, nil, concurrency,
		billing, nil, f.billing, upstream, deferred, nil, nil, nil, channel, nil, nil, platformRepo)
	t.Cleanup(openAI.CloseOpenAIWSPool)
	f.router = gin.New()
	routes.RegisterGatewayRoutes(f.router, &handler.Handlers{
		Gateway:       handler.NewGatewayHandler(generic, openAI, nil, nil, nil, concurrency, f.billing, nil, f.keys, nil, nil, nil, nil, f.cfg, nil),
		OpenAIGateway: &handler.OpenAIGatewayHandler{}, AsyncImage: handler.NewAsyncImageHandler(nil, nil),
	}, middleware.NewAPIKeyAuthMiddleware(f.keys, nil, f.cfg), f.keys, nil, nil, nil, resolver, f.cfg)
	return f, native
}

func TestOpenAIGenericCrossProtocolChatFieldsAndSettlement(t *testing.T) {
	for _, tc := range []struct {
		name             string
		opt              oaGenericChatOptions
		stream, generate bool
		status           int
	}{
		{name: "two_choices_json", generate: true, status: 200},
		{name: "two_choices_sse", stream: true, generate: true, status: 200},
		{name: "bridge_only", opt: oaGenericChatOptions{bridgeOnly: true}, status: 400},
		{name: "cooling_native", opt: oaGenericChatOptions{cooldown: true}, status: 503},
		{name: "cold_catalog", opt: oaGenericChatOptions{cold: true}, generate: true, status: 200},
		// Channel restrictions are intentionally a scheduling error, not an unsupported Chat field.
		{name: "channel_denied", opt: oaGenericChatOptions{channelDeny: true}, status: http.StatusServiceUnavailable},
		{name: "platform_denied", opt: oaGenericChatOptions{platformDeny: true}, status: 429},
		{name: "claude_code_effective_group", opt: oaGenericChatOptions{fallback: true}, generate: true, status: 200},
	} {
		t.Run(tc.name, func(t *testing.T) {
			type observation struct {
				method, path, body string
				holds              map[string]string
				err                error
			}
			seen := make(chan observation, 8)
			var f *oaReceiptHTTPFixture
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				ob := observation{method: r.Method, path: r.URL.Path}
				if r.Method == http.MethodGet {
					seen <- ob
					w.Header().Set("Content-Type", "application/json")
					_, _ = io.WriteString(w, `{"data":[{"id":"gpt-5.4","supported_endpoints":["/responses"]}]}`)
					return
				}
				p, err := io.ReadAll(r.Body)
				ob.body, ob.err = string(p), err
				if err == nil {
					_, hkey := billingInflightKeys(f.user.ID)
					ob.holds, ob.err = integrationRedis.HGetAll(r.Context(), hkey).Result()
				}
				seen <- ob
				if r.URL.Path != "/native/v1/chat/completions" {
					http.Error(w, "bridge cannot preserve n/stop", http.StatusBadRequest)
					return
				}
				if tc.stream {
					w.Header().Set("Content-Type", "text/event-stream")
					_, _ = io.WriteString(w, "data: {\"id\":\"chatcmpl_generic\",\"model\":\"gpt-5.4\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"one\"},\"finish_reason\":\"stop\"}]}\n\ndata: {\"id\":\"chatcmpl_generic\",\"choices\":[{\"index\":1,\"delta\":{\"content\":\"two\"},\"finish_reason\":\"stop\"}]}\n\ndata: {\"choices\":[],\"usage\":{\"prompt_tokens\":11,\"completion_tokens\":9,\"total_tokens\":20}}\n\ndata: [DONE]\n\n")
				} else {
					w.Header().Set("Content-Type", "application/json")
					_, _ = io.WriteString(w, `{"id":"chatcmpl_generic","object":"chat.completion","model":"gpt-5.4","choices":[{"index":0,"message":{"role":"assistant","content":"one"},"finish_reason":"stop"},{"index":1,"message":{"role":"assistant","content":"two"},"finish_reason":"stop"}],"usage":{"prompt_tokens":11,"completion_tokens":9,"total_tokens":20}}`)
				}
			}))
			t.Cleanup(upstream.Close)
			var native *service.Account
			f, native = newOAGenericChatFixture(t, upstream.URL, tc.opt)
			body := oaGenericBody + fmt.Sprintf(`,"stream":%t`, tc.stream)
			if tc.stream {
				body += `,"stream_options":{"include_usage":true}`
			}
			w := httptest.NewRecorder()
			f.request(t.Context(), oaChatPath, body+"}", tc.name, w)
			require.Equal(t, tc.status, w.Code, w.Body.String())
			if tc.opt.cold {
				require.Len(t, seen, 2)
				catalog := <-seen
				require.Equal(t, http.MethodGet, catalog.method)
				require.Equal(t, "/cold/v1/models", catalog.path)
			}
			if !tc.generate {
				require.Empty(t, seen)
				f.assertLedger(t, 0, true)
				if tc.opt.bridgeOnly {
					require.Equal(t, "unsupported_parameter", gjson.Get(w.Body.String(), "error.code").String())
					require.Equal(t, "n", gjson.Get(w.Body.String(), "error.param").String())
				} else {
					require.NotContains(t, w.Body.String(), "unsupported_parameter")
				}
				if tc.opt.channelDeny {
					require.JSONEq(t, "{\"error\":{\"message\":\"Service temporarily unavailable\",\"type\":\"api_error\"}}", w.Body.String())
				}
				if tc.opt.cooldown {
					require.NotEmpty(t, w.Header().Get("Retry-After"))
				}
				return
			}
			require.Len(t, seen, 1)
			ob := <-seen
			require.NoError(t, ob.err)
			require.Equal(t, "/native/v1/chat/completions", ob.path)
			require.EqualValues(t, 2, gjson.Get(ob.body, "n").Int())
			require.JSONEq(t, `["END","###"]`, gjson.Get(ob.body, "stop").Raw)
			require.Len(t, ob.holds, 1)
			price, err := service.NewBillingService(f.cfg, nil).GetModelPricing(oaGenericModel)
			require.NoError(t, err)
			for _, amount := range ob.holds {
				got, err := strconv.ParseFloat(amount, 64)
				require.NoError(t, err)
				// MaxInputTokens=1; 16 output tokens PER choice. Input is not
				// multiplied by n. Compute expected cost independently of the estimator.
				require.InDelta(t, price.InputPricePerToken+2*16*price.OutputPricePerToken, got, 1e-9)
			}
			if tc.stream {
				require.Contains(t, w.Body.String(), `"index":0`)
				require.Contains(t, w.Body.String(), `"index":1`)
				require.Equal(t, 1, strings.Count(w.Body.String(), "data: [DONE]"))
				require.Equal(t, 1, strings.Count(w.Body.String(), `"completion_tokens":9`))
			} else {
				require.Len(t, gjson.Get(w.Body.String(), "choices").Array(), 2)
			}
			f.assertLedger(t, 1, true)
			var accountID, groupID int64
			var input, output int
			var cost float64
			require.NoError(t, integrationDB.QueryRowContext(t.Context(), `SELECT account_id,group_id,input_tokens,output_tokens,actual_cost FROM usage_logs WHERE api_key_id=$1`, f.key.ID).Scan(&accountID, &groupID, &input, &output, &cost))
			require.Equal(t, native.ID, accountID)
			require.Equal(t, f.group.ID, groupID, "settlement follows the authenticated group, not the Claude Code fallback group")
			require.Equal(t, 11, input)
			require.Equal(t, 9, output)
			require.InDelta(t, 11*price.InputPricePerToken+9*price.OutputPricePerToken, cost, 1e-9)
			zkey, _ := billingInflightKeys(f.user.ID)
			require.Zero(t, integrationRedis.ZCard(t.Context(), zkey).Val())
		})
	}
}
