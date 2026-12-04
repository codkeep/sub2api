package service

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"

	"github.com/Wei-Shaw/sub2api/internal/domain"
	"github.com/Wei-Shaw/sub2api/internal/pkg/ctxkey"
	"github.com/Wei-Shaw/sub2api/internal/util/logredact"
	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/tidwall/gjson"
)

type qualityGatewayBinding struct {
	handler http.Handler
}

func (s *AccountQualityService) BindGateway(handler http.Handler) {
	s.gateway.Store(&qualityGatewayBinding{handler: handler})
	s.wake()
}

type qualityProbeKey struct{}

type qualityGatewayProbe struct {
	account, key, group                  int64
	selected, upstreamStatus             int64
	upstreamError, upstreamModel, effort string
}

func qualityGatewayProbeFrom(ctx context.Context) *qualityGatewayProbe {
	if ctx == nil {
		return nil
	}
	v, _ := ctx.Value(qualityProbeKey{}).(*qualityGatewayProbe)
	return v
}

func IsAccountQualityGatewayProbe(ctx context.Context) bool {
	return qualityGatewayProbeFrom(ctx) != nil
}

// The pin is never derived from a header. It narrows the authenticated key's
// existing scheduling scope and cannot be used to select a fallback group.
func AccountQualityKeyMatches(ctx context.Context, k *APIKey) bool {
	p := qualityGatewayProbeFrom(ctx)
	return p == nil || (k != nil && k.ID == p.key && k.GroupID != nil && *k.GroupID == p.group)
}

func qualityAllowsAccount(ctx context.Context, id int64) bool {
	p := qualityGatewayProbeFrom(ctx)
	return p == nil || p.account == id
}

func filterQualityCandidates(ctx context.Context, group *int64, accounts []Account) []Account {
	p := qualityGatewayProbeFrom(ctx)
	if p == nil {
		return accounts
	}
	if group != nil && *group == p.group {
		for i := range accounts {
			if accounts[i].ID == p.account {
				return []Account{accounts[i]}
			}
		}
	}
	return nil
}

// Called at the gateway's selection boundary before a provider is contacted.
func CheckAccountQualitySelection(c *gin.Context, id int64) bool {
	p := qualityGatewayProbeFrom(c.Request.Context())
	if p == nil {
		return true
	}
	if p.account != id {
		c.AbortWithStatusJSON(http.StatusServiceUnavailable, gin.H{"error": gin.H{"message": "监测目标不在当前调度范围内"}})
		return false
	}
	p.selected = id
	p.upstreamStatus, p.upstreamError = 0, ""
	return true
}

func recordQualityUpstreamError(ctx context.Context, status int, message string) {
	if p := qualityGatewayProbeFrom(ctx); p != nil {
		p.upstreamStatus = int64(status)
		p.upstreamError = qualityClean(sanitizeUpstreamErrorMessage(message), 2048)
	}
}

func CaptureAccountQualityOpenAIResult(ctx context.Context, result *OpenAIForwardResult) {
	if p := qualityGatewayProbeFrom(ctx); p != nil && result != nil {
		if result.UpstreamModel != "" {
			p.upstreamModel = result.UpstreamModel
		}
		if result.ReasoningEffort != nil {
			p.effort = *result.ReasoningEffort
		}
	}
}

type qualityGatewayWriter struct {
	header   http.Header
	body     bytes.Buffer
	status   int
	overflow bool
	cancel   context.CancelFunc
}

func (w *qualityGatewayWriter) Header() http.Header { return w.header }
func (w *qualityGatewayWriter) WriteHeader(code int) {
	if w.status == 0 {
		w.status = code
	}
}
func (w *qualityGatewayWriter) Flush() { w.WriteHeader(http.StatusOK) }
func (w *qualityGatewayWriter) Write(p []byte) (int, error) {
	w.WriteHeader(http.StatusOK)
	left := qualityProbeBodyLimit - w.body.Len()
	if len(p) > left {
		w.overflow = true
		w.cancel()
		return 0, errors.New("account quality response exceeds limit")
	}
	return w.body.Write(p)
}

type qualityOutcome struct {
	status, output, note, match, requestID, model, effort string
	raster                                                qualityRaster
	verdict                                               QualityVerdict
	skipContext                                           *QualitySkipContext
	retryable                                             bool
}

func (s *AccountQualityService) probe(ctx context.Context, cancel context.CancelFunc, j qualityJob) (v qualityOutcome) {
	fail := func(note string) qualityOutcome { return qualityOutcome{status: "failed", note: note} }
	if j.key == 0 || j.group == 0 {
		return qualitySkipped("missing_binding", "task", "旧监测未绑定 API 密钥，请编辑任务后重新执行", nil, nil, nil)
	}
	binding := s.gateway.Load()
	// Read only the binding and credential needed to call the gateway; authorization
	// and billing still run in the same middleware as any other API-key request.
	var credential, platform string
	var member bool
	e := s.db.QueryRowContext(ctx, `SELECT k.key,g.platform,EXISTS(SELECT 1 FROM account_groups ag WHERE ag.group_id=g.id AND ag.account_id=$3)`+qualityKeyFrom+` AND k.id=$1 AND g.id=$2`, j.key, j.group, j.account).Scan(&credential, &platform, &member)
	if errors.Is(e, sql.ErrNoRows) {
		return qualitySkipped("binding_unavailable", "task", "API 密钥或绑定分组已不可用，请检查任务配置", nil, nil, nil)
	}
	if e != nil {
		return fail("无法读取监测密钥与账号分组")
	}
	if !member {
		return qualitySkipped("not_in_group", "task", "执行时账号已不在 API 密钥分组", nil, nil, nil)
	}
	a, e := s.probes.accountRepo.GetByID(ctx, j.account)
	if errors.Is(e, ErrAccountNotFound) {
		return qualitySkipped("missing", "account", "指定账号已删除或不存在", nil, nil, nil)
	}
	if e != nil {
		return fail("无法读取指定账号")
	}
	// Diagnose from the same freshly loaded account and parent used to decide
	// whether to dispatch, including retries. Never use a later status for history.
	if outcome, ready := qualityAccountPreflight(a); !ready {
		return outcome
	}
	if outcome, ready := s.qualityCredentialPreflight(ctx, a); !ready {
		return outcome
	}
	path, payload, note := qualityGatewayRequest(a, platform, j)
	if note != "" {
		return qualitySkipped("request_unsupported", "task", note, a, nil, nil)
	}
	body, e := json.Marshal(payload)
	if e != nil {
		return fail("无法创建监测请求")
	}
	probe := &qualityGatewayProbe{account: j.account, key: j.key, group: j.group}
	requestID := uuid.NewString()
	ctx = WithChannelMonitorProbe(context.WithValue(context.WithValue(ctx, qualityProbeKey{}, probe), ctxkey.ClientRequestID, requestID))
	req, e := http.NewRequestWithContext(ctx, http.MethodPost, "http://localhost"+path, bytes.NewReader(body))
	if e != nil {
		return fail("无法创建监测请求")
	}
	req.RequestURI = req.URL.RequestURI()
	req.RemoteAddr = "127.0.0.1:0"
	req.Header.Set("Authorization", "Bearer "+credential)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", "Sub2API-Account-Quality/1")
	w := &qualityGatewayWriter{header: make(http.Header), cancel: cancel}
	binding.handler.ServeHTTP(w, req)
	v.status = "failed"
	if probe.selected != 0 {
		v.requestID = resolveUsageBillingRequestID(ctx, "")
	}
	v.model = probe.upstreamModel
	v.effort = probe.effort
	if w.overflow {
		v.note = "网关输出超过 2 MiB，已中止"
		return v
	}
	result := gjson.ParseBytes(w.body.Bytes())
	if v.model == "" && w.status < 400 {
		v.model = firstNonEmpty(result.Get("modelVersion").String(), result.Get("model").String())
	}
	if v.effort == "" {
		v.effort = result.Get("reasoning.effort").String()
	}
	if ctx.Err() != nil {
		v.note = "请求超时或服务停止"
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			v.note = "监测请求超时，无法确认上游处理结果；未自动重发"
		}
		return v
	}
	if w.status < 200 || w.status >= 300 || result.Get("error.message").Exists() || result.Get("status").String() == "failed" || result.Get("status").String() == "incomplete" {
		message := firstNonEmpty(probe.upstreamError, result.Get("error.message").String(), result.Get("incomplete_details.reason").String(), http.StatusText(w.status))
		for _, status := range []int{int(probe.upstreamStatus), w.status} {
			if status >= 400 {
				if label := http.StatusText(status); label != "" && !strings.Contains(strings.ToLower(message), strings.ToLower(label)) {
					message = label + ": " + message
				}
			}
		}
		if credential != "" {
			message = strings.ReplaceAll(message, credential, "[REDACTED]")
		}
		status := w.status
		if status == 0 {
			status = http.StatusBadGateway
		}
		v.note = qualityClean(logredact.RedactText(fmt.Sprintf("请求失败（HTTP %d）：%s", status, firstNonEmpty(message, http.StatusText(status))), "api_key", "authorization"), 2048)
		v.match = v.note
		// Gateway/transport timeouts and 5xx do not establish that the
		// original inference was rejected before being processed.
		v.retryable = probe.selected == j.account && qualityRetryableUpstreamStatus(int(probe.upstreamStatus)) &&
			w.status != 0 && w.status != http.StatusRequestTimeout && w.status != http.StatusGatewayTimeout
		return v
	}
	if probe.selected != j.account {
		v.note = "网关未确认命中目标账号"
		return v
	}
	out := qualityGatewayText(path, result, w.body.Bytes())
	v.output = qualityClean(out, qualityOutputLimit)
	hasText := strings.TrimSpace(out) != ""
	if j.format.rendersRaster() || !hasText || len(out) > qualityOutputLimit {
		v.raster = qualityGatewayRaster(path, result)
		if v.raster.image == "" {
			v.raster = qualityTextRaster(out)
		}
	}
	if len(out) > qualityOutputLimit {
		v.note = "文本输出超过 128 KiB，已保留部分内容"
		if v.raster.image == "" {
			return v
		}
	}
	if !hasText {
		if v.raster.image == "" {
			v.note = "模型未返回可展示的输出（文本或受支持的内嵌图片）"
			return v
		}
		if !j.format.rendersRaster() {
			v.note = "模型只返回栅格图，当前模板未启用栅格图预览"
		}
	}
	v.status = "completed"
	v.match = v.output
	judgeText := v.output
	if j.format.Fallback == qualityFallbackDemote {
		// A demotion decision must not mistake a truncated excerpt for the full output.
		judgeText = out
	}
	// A raster-only response has no text to evaluate. Do not interpret it
	// as a keyword mismatch, even if the template enables demotion.
	if hasText {
		v.verdict = qualityJudge(j.format, judgeText, j)
	}
	return v
}

func qualityRetryableUpstreamStatus(status int) bool {
	return status >= 400 && status < 500 && status != http.StatusRequestTimeout
}

func qualityGatewayRequest(a *Account, platform string, j qualityJob) (string, map[string]any, string) {
	if j.effort != "" && a.Platform != PlatformOpenAI {
		return "", nil, "此账号不支持所选思考等级"
	}
	// Use the group's public protocol routing, not raw upstream credentials or
	// a locally guessed model alias. The gateway validates model support/mapping.
	if (platform == PlatformTypeSafe || platform == PlatformComposite) && a.IsTypeSafe() {
		return "/v1/systemone", map[string]any{"model": j.model, "state": j.prompt, "questions": map[string]any{"probe": map[string]string{"type": "noul", "instructions": j.prompt}}}, ""
	}
	if platform == PlatformGemini || (platform == PlatformComposite || platform == PlatformAntigravity) && (a.Platform == PlatformGemini || a.Platform == PlatformAntigravity && strings.HasPrefix(strings.ToLower(qualityMappedModel(a, j.model)), "gemini")) {
		prefix := ""
		if platform == PlatformAntigravity {
			prefix = "/antigravity"
		}
		path := prefix + "/v1beta/models/" + url.PathEscape(strings.TrimPrefix(j.model, "models/")) + ":generateContent"
		return path, map[string]any{"contents": []any{map[string]any{"role": "user", "parts": []any{map[string]string{"text": j.prompt}}}}, "generationConfig": map[string]int{"maxOutputTokens": qualityProbeMaxTokens}}, ""
	}
	messages := []map[string]string{{"role": "user", "content": j.prompt}}
	if domain.UsesOpenAIGateway(platform) || platform == PlatformComposite && domain.UsesOpenAIGateway(a.Platform) {
		if qualityOpenAIUsesResponses(a) || j.effort != "" {
			if !qualityOpenAIUsesResponses(a) {
				return "", nil, "此账号的协议不支持所选思考等级"
			}
			body := map[string]any{"model": j.model, "input": j.prompt, "max_output_tokens": qualityProbeMaxTokens, "store": false}
			if a.IsOpenAIOAuthLike() {
				// Codex requires instructions. Supply a minimal value so neither
				// forwarding path adds the full coding-agent prompt to this probe.
				body["instructions"] = "Follow the user's request."
			}
			if j.effort != "" {
				body["reasoning"] = map[string]string{"effort": j.effort}
			}
			return "/v1/responses", body, ""
		}
		return "/v1/chat/completions", map[string]any{"model": j.model, "messages": messages, "max_tokens": qualityProbeMaxTokens}, ""
	}
	if j.effort != "" {
		return "", nil, "密钥分组的协议不支持所选思考等级"
	}
	return "/v1/messages", map[string]any{"model": j.model, "messages": messages, "max_tokens": qualityProbeMaxTokens}, ""
}

func qualityGatewayText(path string, r gjson.Result, body []byte) string {
	var out strings.Builder
	add := func(values gjson.Result) {
		for _, v := range values.Array() {
			if v.Get("thought").Bool() {
				continue
			}
			if typ := v.Get("type").String(); typ != "" && typ != "text" && typ != "output_text" {
				continue
			}
			out.WriteString(v.Get("text").String())
		}
	}
	switch path {
	case "/v1/systemone":
		if r.IsObject() {
			return string(body)
		}
	case "/v1/responses":
		for _, item := range r.Get("output").Array() {
			if item.Get("type").String() == "message" {
				add(item.Get("content"))
			}
		}
		if out.Len() == 0 {
			return r.Get("output_text").String()
		}
	case "/v1/chat/completions":
		content := r.Get("choices.0.message.content")
		if content.Type == gjson.String {
			return content.String()
		}
		add(content)
	case "/v1/messages":
		add(r.Get("content"))
	default:
		add(r.Get("candidates.0.content.parts"))
	}
	return out.String()
}

var _ http.Flusher = (*qualityGatewayWriter)(nil)
