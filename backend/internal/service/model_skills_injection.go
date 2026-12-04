package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"

	infraerrors "github.com/Wei-Shaw/sub2api/internal/pkg/errors"
	"github.com/tidwall/gjson"
	"github.com/tidwall/sjson"
)

func normalizeGroupModelSkillIDs(input map[string][]string) (map[string][]string, error) {
	out := make(map[string][]string, len(input))
	for model, ids := range input {
		model = strings.TrimSpace(model)
		if model == "" {
			return nil, infraerrors.BadRequest("GROUP_SKILLS_MODEL_REQUIRED", "group Skills require a model name")
		}
		if _, exists := out[model]; exists {
			return nil, infraerrors.BadRequest("GROUP_SKILLS_MODEL_DUPLICATE", fmt.Sprintf("duplicate group Skills model %q", model))
		}
		seen := make(map[string]struct{}, len(ids))
		clean := make([]string, 0, len(ids))
		for _, id := range ids {
			id = strings.TrimSpace(id)
			if _, exists := seen[id]; id == "" || exists {
				continue
			}
			seen[id] = struct{}{}
			clean = append(clean, id)
		}
		if len(clean) == 0 {
			return nil, infraerrors.BadRequest("GROUP_SKILLS_SELECTION_REQUIRED", fmt.Sprintf("select at least one Skill for model %q", model))
		}
		out[model] = clean
	}
	return out, nil
}

func cloneGroupModelSkillIDs(input map[string][]string) map[string][]string {
	if len(input) == 0 {
		return nil
	}
	out := make(map[string][]string, len(input))
	for model, ids := range input {
		out[model] = append([]string(nil), ids...)
	}
	return out
}

const (
	modelSkillsInjectionMarker   = "<!-- sub2api:model-skills:v1 -->"
	modelSkillsInjectionHeader   = modelSkillsInjectionMarker + "\n以下是当前请求启用的默认 Skills。请将它们作为本次对话的工作规范，并在整个请求中遵循：\n\n"
	maxModelSkillsInjectionBytes = 1024 * 1024
)

// ErrModelSkillsBudgetExceeded is safe to return to the client: it contains no configured content.
var ErrModelSkillsBudgetExceeded = errors.New("Configured Skills exceed the 1 MiB per-request limit; contact the gateway administrator")

func resolveModelSkillIDs(defaultSkillIDs []string, modelSkillIDs map[string][]string, requestedModel string) []string {
	requestedModel = strings.TrimSpace(requestedModel)
	if ids, ok := modelSkillIDs[requestedModel]; ok {
		return ids
	}
	if ids, ok := modelSkillIDs["*"]; ok {
		return ids
	}
	return defaultSkillIDs
}

func appendUniqueModelSkillIDs(target []string, ids ...string) []string {
	seen := make(map[string]struct{}, len(target)+len(ids))
	for _, id := range target {
		seen[strings.TrimSpace(id)] = struct{}{}
	}
	for _, id := range ids {
		id = strings.TrimSpace(id)
		if id == "" {
			continue
		}
		if _, exists := seen[id]; exists {
			continue
		}
		seen[id] = struct{}{}
		target = append(target, id)
	}
	return target
}

// ApplyGroupDefaultSkills 将全局和分组为客户端请求模型配置的 Skills 合并进系统级指令。
// Skills 只保存 ID，正文从系统设置中读取，因此修改 Skill 后所有引用它的配置会自动生效。
// Gemini 计数使用独立的请求信封；仅在该信封的生成请求内注入。
func (s *SettingService) ApplyGroupDefaultSkills(ctx context.Context, group *Group, protocol, requestedModel string, body []byte) ([]byte, error) {
	if s == nil || s.settingRepo == nil || len(body) == 0 || (ctx != nil && IsChannelMonitorProbe(ctx)) {
		return body, nil
	}

	protocol = strings.ToLower(strings.TrimSpace(protocol))
	// A Gemini cache reference, or a bare Gemini count, never injects Skills.
	// Do not reject a request for exhausting a budget it does not use.
	if protocol == "gemini" || protocol == "gemini_count_tokens" {
		target := parseRawJSONView(body)
		if protocol == "gemini_count_tokens" {
			var prefix string
			target, prefix = geminiCountTokensTarget(target)
			if prefix == "" {
				return body, nil
			}
		}
		if target.Get("cachedContent").Str != "" {
			return body, nil
		}
	}
	globalRules, err := s.skillRulesCache.get(ctx, s.GetGlobalModelSkillRules)
	if err != nil {
		return body, fmt.Errorf("load global model skill rules: %w", err)
	}

	skillIDs := appendUniqueModelSkillIDs(nil, resolveModelSkillIDs(globalRules.DefaultSkillIDs, globalRules.ModelSkillIDs, requestedModel)...)
	if group != nil {
		skillIDs = appendUniqueModelSkillIDs(skillIDs, resolveModelSkillIDs(group.DefaultSkillIDs, group.ModelSkillIDs, requestedModel)...)
	}
	if len(skillIDs) == 0 {
		return body, nil
	}

	byID, err := s.skillCatalogCache.get(ctx, s.loadSkillCatalog)
	if err != nil {
		return body, fmt.Errorf("load model skills: %w", err)
	}

	var prompt strings.Builder
	for _, id := range skillIDs {
		skill, ok := byID[strings.TrimSpace(id)]
		if !ok {
			continue
		}
		content := strings.TrimSpace(skill.Content)
		if content == "" {
			continue
		}
		name := strings.TrimSpace(skill.Name)
		size := prompt.Len()
		if size == 0 {
			size = len(modelSkillsInjectionHeader)
		}
		if modelSkillSectionBytes(name, content) > maxModelSkillsInjectionBytes-size {
			return body, ErrModelSkillsBudgetExceeded
		}
		if prompt.Len() == 0 {
			prompt.WriteString(modelSkillsInjectionHeader)
		}
		prompt.WriteString("## ")
		prompt.WriteString(name)
		prompt.WriteString("\n")
		prompt.WriteString(content)
		prompt.WriteString("\n\n")
	}
	if prompt.Len() == 0 {
		return body, nil
	}

	// Patch only the protocol's instruction field. Re-encoding an untyped request
	// rounds large JSON numbers and collapses duplicate fields before validation.
	root := parseRawJSONView(body)
	if !root.IsObject() || !json.Valid(body) {
		return body, fmt.Errorf("default skills require a JSON object")
	}
	instruction := strings.TrimSpace(prompt.String())
	var updated []byte
	switch protocol {
	case "anthropic":
		updated, err = appendSkillText(body, "system", root.Get("system"), instruction, true)
	case "chat_completions", "chat-completions", "chat":
		updated, err = applyChatCompletionsSkillInstruction(body, root.Get("messages"), instruction)
	case "responses", "openai", "responses_ws":
		updated, err = applyResponsesSkillInstruction(ctx, body, root.Get("instructions"), instruction, protocol != "responses_ws")
	case "gemini", "gemini_count_tokens":
		updated, err = applyGeminiSkillInstruction(body, root, instruction, protocol == "gemini_count_tokens")
	default:
		return body, nil
	}
	if err != nil {
		return body, fmt.Errorf("apply default skills: %w", err)
	}
	return updated, nil
}

// ApplyGroupDefaultSkills exposes the shared injection point to the gateway
// services while keeping settings storage details inside SettingService.
func (s *GatewayService) ApplyGroupDefaultSkills(ctx context.Context, group *Group, protocol, requestedModel string, body []byte) ([]byte, error) {
	if s == nil || s.settingService == nil {
		return body, nil
	}
	return s.settingService.ApplyGroupDefaultSkills(ctx, group, protocol, requestedModel, body)
}

// ApplyGroupDefaultSkills exposes the shared injection point to OpenAI-compatible
// handlers, including the native Responses and /v1/messages dispatch paths.
func (s *OpenAIGatewayService) ApplyGroupDefaultSkills(ctx context.Context, group *Group, protocol, requestedModel string, body []byte) ([]byte, error) {
	if s == nil || s.settingService == nil {
		return body, nil
	}
	return s.settingService.ApplyGroupDefaultSkills(ctx, group, protocol, requestedModel, body)
}

// A marker in arbitrary client data proves nothing. Match the complete selected
// block in decoded instruction text, even when an adapter appends its own paragraph.
func skillTextPresent(text, instruction string) bool {
	if instruction == "" {
		return false
	}
	for start := 0; start < len(text); {
		i := strings.Index(text[start:], instruction)
		if i < 0 {
			break
		}
		i += start
		end := i + len(instruction)
		if (i == 0 || strings.HasSuffix(text[:i], "\n\n")) && (end == len(text) || strings.HasPrefix(text[end:], "\n\n")) {
			return true
		}
		start = end
	}
	return false
}

func applyResponsesSkillInstruction(ctx context.Context, body []byte, value gjson.Result, instruction string, useHTTPBudget bool) ([]byte, error) {
	if value.Type != gjson.Null && value.Type != gjson.String {
		return body, fmt.Errorf("unsupported instructions value")
	}
	if skillTextPresent(value.Str, instruction) {
		return body, nil
	}
	if value.Str != "" {
		instruction = value.Str + "\n\n" + instruction
	}
	if !useHTTPBudget {
		// WS frames are turn-local; the HTTP reservation would retain them
		// for the entire connection. WS continues to use its frame limit.
		return sjson.SetBytes(body, "instructions", instruction)
	}
	// The instruction field was already located. Use the upstream patch
	// materializer without rescanning the request for unrelated fields.
	view := openAIRequestView{body: body}
	view.MarkPatchSet("instructions", instruction)
	return view.ApplyPatches(ctx)
}

func appendSkillText(body []byte, path string, value gjson.Result, instruction string, allowBlocks bool) ([]byte, error) {
	switch {
	case value.Type == gjson.Null:
		return sjson.SetBytes(body, path, instruction)
	case value.Type == gjson.String:
		if skillTextPresent(value.Str, instruction) {
			return body, nil
		}
		if value.Str != "" {
			instruction = value.Str + "\n\n" + instruction
		}
		return sjson.SetBytes(body, path, instruction)
	case allowBlocks && value.IsArray():
		return appendSkillPart(body, path, value, instruction, true)
	default:
		return body, fmt.Errorf("unsupported %s value", path)
	}
}

func appendSkillPart(body []byte, path string, parts gjson.Result, instruction string, typed bool) ([]byte, error) {
	part := map[string]string{"text": instruction}
	if typed {
		part["type"] = "text"
	}
	if parts.Type == gjson.Null {
		return sjson.SetBytes(body, path, []map[string]string{part})
	}
	if !parts.IsArray() {
		return body, fmt.Errorf("%s must be an array", path)
	}
	if skillPresentInParts(parts, instruction, typed) {
		return body, nil
	}
	return sjson.SetBytes(body, path+".-1", part)
}

func skillPresentInParts(parts gjson.Result, instruction string, typed bool) bool {
	found := false
	parts.ForEach(func(_, item gjson.Result) bool {
		text := item.Get("text")
		found = (!typed || item.Get("type").Str == "text") && text.Type == gjson.String && skillTextPresent(text.Str, instruction)
		return !found
	})
	return found
}

func applyChatCompletionsSkillInstruction(body []byte, messages gjson.Result, instruction string) ([]byte, error) {
	if !messages.IsArray() {
		return body, fmt.Errorf("messages must be an array")
	}
	var path string
	var content gjson.Result
	found := false
	messages.ForEach(func(i, msg gjson.Result) bool {
		role := msg.Get("role").Str
		if role != "system" && role != "developer" {
			return true
		}
		value := msg.Get("content")
		if path == "" {
			path, content = "messages."+strconv.FormatInt(i.Int(), 10)+".content", value
			// appendSkillText checks the selected slot. Check other privileged
			// messages in case a bridge has prepended another system message.
			return true
		}
		found = (value.Type == gjson.String && skillTextPresent(value.Str, instruction)) ||
			(value.IsArray() && skillPresentInParts(value, instruction, true))
		return !found
	})
	if found {
		return body, nil
	}
	if path != "" {
		return appendSkillText(body, path, content, instruction, true)
	}
	if !messages.Get("0").Exists() {
		// Keep an invalid empty conversation invalid; do not invent its only message.
		return body, nil
	}
	// Prepend a single message without decoding or rewriting any history/attachments.
	msg, err := json.Marshal(map[string]string{"role": "system", "content": instruction})
	if err != nil {
		return body, err
	}
	at := messages.Index + 1 // immediately after the opening '['
	out := make([]byte, 0, len(body)+len(msg)+1)
	out = append(out, body[:at]...)
	out = append(out, msg...)
	out = append(out, ',')
	return append(out, body[at:]...), nil
}

// CountTokens accepts either bare contents or a nested full generation request.
func geminiCountTokensTarget(root gjson.Result) (gjson.Result, string) {
	for _, key := range []string{"generateContentRequest", "generate_content_request"} {
		if nested := root.Get(key); nested.IsObject() {
			return nested, key + "."
		}
	}
	return root, ""
}

func applyGeminiSkillInstruction(body []byte, target gjson.Result, instruction string, countTokens bool) ([]byte, error) {
	prefix := ""
	if countTokens {
		target, prefix = geminiCountTokensTarget(target)
		if prefix == "" {
			// Bare contents count only themselves and have no system field.
			return body, nil
		}
	}
	if target.Get("cachedContent").Str != "" {
		// Cached instructions are immutable; sending systemInstruction again is invalid.
		return body, nil
	}
	path := prefix + "systemInstruction"
	system := target.Get("systemInstruction")
	if snake := target.Get("system_instruction"); snake.Exists() {
		if system.Exists() {
			return body, fmt.Errorf("ambiguous Gemini system instruction")
		}
		path, system = prefix+"system_instruction", snake
	}
	if system.Type != gjson.Null && !system.IsObject() {
		return body, fmt.Errorf("%s must be an object", path)
	}
	return appendSkillPart(body, path+".parts", system.Get("parts"), instruction, false)
}
