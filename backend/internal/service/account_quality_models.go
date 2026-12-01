package service

import (
	"context"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/Wei-Shaw/sub2api/internal/pkg/antigravity"
	"github.com/Wei-Shaw/sub2api/internal/pkg/claude"
	"github.com/Wei-Shaw/sub2api/internal/pkg/geminicli"
	"github.com/Wei-Shaw/sub2api/internal/pkg/openai"
	"github.com/Wei-Shaw/sub2api/internal/pkg/openai_compat"
	"github.com/Wei-Shaw/sub2api/internal/pkg/typesafe"
	"github.com/Wei-Shaw/sub2api/internal/pkg/xai"
)

type QualityModel struct {
	ID      string   `json:"id"`
	Name    string   `json:"display_name"`
	Efforts []string `json:"reasoning_efforts"`
}

type QualityCatalog struct {
	Models   []QualityModel `json:"models"`
	Fallback bool           `json:"fallback"`
}

func qualityOpenAIUsesResponses(a *Account) bool {
	return a.IsOpenAIOAuthLike() || a.IsOpenAI() && a.Type == AccountTypeAPIKey && openai_compat.ShouldUseResponsesAPI(a.Extra)
}

func qualityMappedModel(a *Account, model string) string {
	if a.IsOpenAIPassthroughEnabled() {
		return model
	}
	return a.GetMappedModel(model)
}

func qualityReasoningLevels(a *Account, model string) []string {
	if !qualityOpenAIUsesResponses(a) {
		return []string{}
	}
	upstream := qualityMappedModel(a, model)
	if a.IsOpenAIOAuthLike() {
		upstream = normalizeOpenAIModelForUpstream(a, upstream)
	}
	levels := []string{}
	switch {
	case openai.IsGPT61TerraModelSpelling(upstream):
		levels = append(levels, "none")
	case upstream == "gpt-5" || upstream == "gpt-5-mini" || upstream == "gpt-5-nano":
		levels = append(levels, "minimal")
	}
	if isOpenAICodexReasoningGPTModel(upstream) {
		for _, v := range configuredCodexGPTReasoningLevels(upstream) {
			if v.Effort == "ultra" && (openai.GPT62ModelID(upstream) != "" || openai.IsGPT61SolModelSpelling(upstream)) {
				continue
			}
			if v.Effort == "xhigh" && (upstream == "gpt-5" || upstream == "gpt-5-mini" || upstream == "gpt-5-nano") {
				continue
			}
			levels = append(levels, v.Effort)
		}
	}
	return levels
}

func qualitySupportsEffort(a *Account, model, effort string) bool {
	for _, v := range qualityReasoningLevels(a, model) {
		if v == effort {
			return true
		}
	}
	return false
}

func qualityMediaModel(model string) bool {
	id := strings.ToLower(codexProviderQualifiedModelID(model))
	return isOpenAIImageModel(id) || isCodexDedicatedMediaModel(id) || isGrokImageGenerationModel(id) || isGrokVideoGenerationModel(id) || isImageGenerationModel(id) ||
		strings.HasPrefix(id, "text-embedding-") || strings.HasPrefix(id, "gemini-embedding")
}

func qualityModelAllowed(a *Account, model string) bool {
	if !qualityModel.MatchString(model) || !a.IsModelSupported(model) || qualityMediaModel(model) || qualityMediaModel(qualityMappedModel(a, model)) {
		return false
	}
	if a.IsTypeSafe() {
		return a.GetMappedModel(model) == a.GetMappedModel(typesafe.JevLatestModel)
	}
	if a.IsBedrock() {
		_, ok := ResolveBedrockModelID(a, model)
		return ok
	}
	return true
}

func (s *AccountQualityService) Models(ctx context.Context, userID, keyID, groupID, id int64) (QualityCatalog, error) {
	out := QualityCatalog{Models: []QualityModel{}}
	// Use only the chosen account, with the same discovery/auth handling,
	// URL validation and proxy as the account admin picker.
	ctx, cancel := context.WithTimeout(ctx, 25*time.Second)
	defer cancel()
	if err := qualityCheckOwnedKey(ctx, s.db, userID, keyID, groupID); err != nil {
		return out, err
	}
	a, err := s.probes.accountRepo.GetByID(ctx, id)
	if err != nil {
		return out, err
	}
	if a == nil || !slices.Contains(a.GroupIDs, groupID) {
		return out, qualityBad("模型来源账号不属于所选密钥的分组")
	}
	if !a.IsActive() || a.IsSyntheticUITest() || !s.qualityCredentialsAvailable(ctx, a) {
		return out, qualityConflict("此账号当前不可用于获取模型")
	}

	live := make(map[string]string)
	if a.IsOpenAI() {
		var models []openai.Model
		models, err = s.probes.FetchOpenAIAccountModels(ctx, a)
		for _, m := range models {
			live[m.ID] = m.DisplayName
		}
	} else {
		var models []string
		var body []byte
		models, body, err = s.probes.fetchUpstreamModelList(ctx, a)
		var metadata map[string]UpstreamModelMetadata
		if len(body) > 0 {
			_, metadata, _ = extractUpstreamModelCatalog(body, a.IsGrok())
		}
		for _, id := range models {
			live[id] = metadata[id].DisplayName
		}
	}
	if ctx.Err() != nil && ctx.Err() != context.DeadlineExceeded {
		return out, ctx.Err()
	}
	if err != nil {
		out.Fallback = true
		live = qualityConfiguredModels(a)
	} else if !a.IsOpenAI() {
		// Only add aliases whose target the account actually returned. Keep the
		// request-side model names so a task can use account-specific mappings.
		for alias, target := range a.GetModelMapping() {
			if _, ok := live[target]; ok {
				if _, present := live[alias]; !present {
					live[alias] = alias
				}
			}
		}
	}
	for id, name := range live {
		if !qualityModelAllowed(a, id) {
			continue
		}
		if name == "" {
			name = id
		}
		out.Models = append(out.Models, QualityModel{ID: id, Name: name, Efforts: qualityReasoningLevels(a, id)})
	}
	sort.Slice(out.Models, func(i, j int) bool { return out.Models[i].ID < out.Models[j].ID })
	return out, nil
}

func qualityConfiguredModels(a *Account) map[string]string {
	models := map[string]string{}
	if !a.IsOpenAIPassthroughEnabled() {
		for alias := range a.GetModelMapping() {
			if qualityModel.MatchString(alias) {
				name := alias
				if a.IsOpenAI() {
					name = openaiCodexDisplayName(alias)
				}
				models[alias] = name
			}
		}
	}
	if len(models) > 0 {
		return models
	}
	switch a.Platform {
	case PlatformOpenAI:
		for _, m := range openai.DefaultModels {
			models[m.ID] = m.DisplayName
		}
	case PlatformAnthropic:
		for _, m := range claude.DefaultModels {
			models[m.ID] = m.DisplayName
		}
	case PlatformGemini:
		catalog := geminicli.DefaultModels
		if a.IsOAuth() && a.IsGeminiGoogleOne() {
			catalog = geminicli.GoogleOneModels
		}
		for _, m := range catalog {
			models[m.ID] = m.DisplayName
		}
	case PlatformAntigravity:
		for _, m := range antigravity.DefaultModels() {
			models[m.ID] = m.DisplayName
		}
	case PlatformGrok:
		for _, m := range xai.DefaultModels() {
			models[m.ID] = m.DisplayName
		}
	default:
		if a.IsTypeSafe() {
			models[typesafe.JevLatestModel] = typesafe.JevLatestModel
		} else if id := a.providerDefaultTestModel(); id != "" {
			models[id] = id
		}
	}
	return models
}
