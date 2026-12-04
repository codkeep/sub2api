//go:build unit

package service

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/Wei-Shaw/sub2api/internal/config"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"
)

// Compare the same business request across versions before any upstream error
// is supplied. Only recorded, synthetic requests enter the snapshot.
func TestOpenAIResponsesFirstAttemptWireCompatibility(t *testing.T) {
	gin.SetMode(gin.TestMode)
	settings := &SettingService{settingRepo: &modelSkillsProbeSettingRepo{values: map[string]string{
		SettingKeyModelSkills:           `[{"id":"wire-skill","name":"Fixture","content":"A short gateway Skill."}]`,
		SettingKeyGlobalModelSkillRules: `{"model_skill_ids":{"client-alias":["wire-skill"]}}`,
	}}}
	ctx := context.Background()
	const original = `{"model":"client-alias","stream":true,"instructions":"Original instructions.","input":[{"type":"message","role":"user","content":[{"type":"input_text","text":"hello"}]}],"prompt_cache_key":"fixture-cache","reasoning":{"effort":"high"}}`
	proxyID := int64(4)
	for _, accountType := range []string{AccountTypeAPIKey, AccountTypeOAuth} {
		for _, passthrough := range []bool{false, true} {
			for _, withSkills := range []bool{false, true} {
				t.Run(fmt.Sprintf("%s/passthrough_%t/skills_%t", accountType, passthrough, withSkills), func(t *testing.T) {
					account := instructionsEchoOAuthAccount(passthrough)
					if accountType == AccountTypeAPIKey {
						account.Type = AccountTypeAPIKey
						account.Credentials = map[string]any{"api_key": "fixture-token", "base_url": "https://api.example.test"}
					}
					account.ProxyID = &proxyID
					account.Proxy = &Proxy{ID: proxyID, Protocol: "http", Host: "proxy.example.test", Port: 3128}
					req := httptest.NewRequest(http.MethodPost, "/v1/responses", nil)
					req.Header.Set("User-Agent", "codex_cli_rs/0.88.0")
					req.Header.Set("Originator", "codex_cli_rs")
					req.Header.Set("Content-Type", "application/json")
					recorder := httptest.NewRecorder()
					c, _ := gin.CreateTestContext(recorder)
					c.Request = req
					SetOpenAIClientTransport(c, OpenAIClientTransportHTTP)
					body := []byte(original)
					CaptureOpenAIResponsesClientInstructions(c, body)
					if withSkills {
						var err error
						body, err = settings.ApplyGroupDefaultSkills(ctx, &Group{DefaultSkillIDs: []string{"wire-skill"}}, "responses", "client-alias", body)
						require.NoError(t, err)
					}
					upstream := instructionsEchoUpstream(gjson.GetBytes(body, "instructions").Raw)
					svc := &OpenAIGatewayService{cfg: &config.Config{}, httpUpstream: upstream}
					result, err := svc.Forward(ctx, c, account, svc.ReplaceModelInBody(body, "gpt-5.3-codex"))
					require.NoError(t, err)
					require.NotNil(t, result)
					require.Equal(t, 5, result.Usage.OutputTokens)
					require.Equal(t, http.StatusOK, recorder.Code)
					require.Equal(t, "Original instructions.", sseResponseInstructions(t, recorder.Body.String(), "response.completed").String())
					require.Len(t, upstream.requests, 1)
					require.Equal(t, "http://proxy.example.test:3128", upstream.lastProxyURL)
					require.Equal(t, http.MethodPost, upstream.lastReq.Method)
					require.Equal(t, "gpt-5.3-codex", gjson.GetBytes(upstream.lastBody, "model").String())
					require.Equal(t, "high", gjson.GetBytes(upstream.lastBody, "reasoning.effort").String())
					count := 0
					if withSkills {
						count = 1
					}
					require.Equal(t, count, strings.Count(gjson.GetBytes(upstream.lastBody, "instructions").String(), "A short gateway Skill."))
					var normalized map[string]any
					require.NoError(t, json.Unmarshal(upstream.lastBody, &normalized))
					canonical, err := json.Marshal(normalized)
					require.NoError(t, err)
					// Compare transport/identity policy headers, not generated IDs.
					header := upstream.lastReq.Header
					label := fmt.Sprintf("%s/%t/%t", accountType, passthrough, withSkills)
					t.Logf("wire %s %s host=%s proxy=%s body=%x ua=%q originator=%q beta=%q type=%q accept=%q account=%q", label, upstream.lastReq.URL, upstream.lastReq.Host, upstream.lastProxyURL,
						sha256.Sum256(canonical), header.Get("User-Agent"), header.Get("Originator"), header.Get("OpenAI-Beta"), header.Get("Content-Type"), header.Get("Accept"), header.Get("ChatGPT-Account-Id"))
				})
			}
		}
	}
}
