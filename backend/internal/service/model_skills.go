package service

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
)

const (
	SettingKeyModelSkills           = "model_skills"
	SettingKeyGlobalModelSkillRules = "global_model_skill_rules"
)

// ModelSkillRuleConfig stores the model-to-Skill rules used by global settings
// and groups. A model named "*" matches all requested models.
type ModelSkillRuleConfig struct {
	DefaultSkillIDs []string            `json:"default_skill_ids"`
	ModelSkillIDs   map[string][]string `json:"model_skill_ids"`
}

// ModelSkill 是管理员维护的可复用模型技能说明。正文按 UTF-8 文本保存，
// 分组只保存 ID，便于修改技能内容后所有引用自动生效。
type ModelSkill struct {
	ID        string    `json:"id"`
	Name      string    `json:"name"`
	Filename  string    `json:"filename,omitempty"`
	Content   string    `json:"content"`
	CreatedAt time.Time `json:"created_at"`
	UpdatedAt time.Time `json:"updated_at"`
}

const maxModelSkillContentBytes = 512 * 1024

func (s *SettingService) GetModelSkills(ctx context.Context) ([]ModelSkill, error) {
	if s == nil || s.settingRepo == nil {
		return []ModelSkill{}, nil
	}
	raw, err := s.settingRepo.GetValue(ctx, SettingKeyModelSkills)
	if err != nil {
		if errors.Is(err, ErrSettingNotFound) {
			return []ModelSkill{}, nil
		}
		return nil, err
	}
	return decodeModelSkills(raw)
}

func decodeModelSkills(raw string) ([]ModelSkill, error) {
	if strings.TrimSpace(raw) == "" {
		return []ModelSkill{}, nil
	}
	var skills []ModelSkill
	if err := json.Unmarshal([]byte(raw), &skills); err != nil {
		return nil, fmt.Errorf("decode model skills: %w", err)
	}
	if skills == nil {
		skills = []ModelSkill{}
	}
	return skills, nil
}

// editModelSkills applies one administration operation to the latest catalog, not
// to the gateway's cached snapshot. Only publish invalidation after commit.
func (s *SettingService) editModelSkills(ctx context.Context, edit func([]ModelSkill) ([]ModelSkill, error), validateBudget bool) error {
	if s == nil || s.settingRepo == nil {
		return errors.New("model skill storage unavailable")
	}
	s.skillAdminWriteMu.Lock()
	defer s.skillAdminWriteMu.Unlock()
	var rules ModelSkillRuleConfig
	var groups []Group
	if validateBudget {
		var err error
		rules, err = s.GetGlobalModelSkillRules(ctx)
		if err != nil {
			return err
		}
		groups, err = s.modelSkillGroups(ctx)
		if err != nil {
			return err
		}
	}
	encodeEdit := func(skills []ModelSkill) (string, error) {
		var before map[string]int
		if validateBudget {
			before = modelSkillSectionSizes(skills)
		}
		next, err := edit(skills)
		if err != nil {
			return "", err
		}
		if validateBudget {
			if conflicts := collectModelSkillConflicts(groups, before, modelSkillSectionSizes(next), rules, rules, true); len(conflicts) != 0 {
				return "", conflicts[0].err()
			}
		}
		data, err := json.Marshal(next)
		return string(data), err
	}
	if writer, ok := s.settingRepo.(interface {
		EditModelSkillCatalog(context.Context, func(string) (string, error)) error
	}); ok {
		err := writer.EditModelSkillCatalog(ctx, func(raw string) (string, error) {
			skills, err := decodeModelSkills(raw)
			if err != nil {
				return "", err
			}
			return encodeEdit(skills)
		})
		if err != nil {
			return err
		}
	} else {
		// Compatibility for non-transactional SettingRepository implementations.
		skills, err := s.GetModelSkills(ctx)
		if err != nil {
			return err
		}
		raw, err := encodeEdit(skills)
		if err != nil {
			return err
		}
		if err := s.settingRepo.Set(ctx, SettingKeyModelSkills, raw); err != nil {
			return err
		}
	}
	s.skillCatalogCache.invalidate()
	return nil
}

func normalizeModelSkillIDs(ids []string) []string {
	seen := make(map[string]struct{}, len(ids))
	out := make([]string, 0, len(ids))
	for _, id := range ids {
		id = strings.TrimSpace(id)
		if id == "" {
			continue
		}
		if _, exists := seen[id]; exists {
			continue
		}
		seen[id] = struct{}{}
		out = append(out, id)
	}
	return out
}

func normalizeModelSkillRuleConfig(input ModelSkillRuleConfig) (ModelSkillRuleConfig, error) {
	modelSkillIDs, err := normalizeGroupModelSkillIDs(input.ModelSkillIDs)
	if err != nil {
		return ModelSkillRuleConfig{}, err
	}
	return ModelSkillRuleConfig{
		DefaultSkillIDs: normalizeModelSkillIDs(input.DefaultSkillIDs),
		ModelSkillIDs:   modelSkillIDs,
	}, nil
}

// GetGlobalModelSkillRules returns the rules configured under System Settings.
func (s *SettingService) GetGlobalModelSkillRules(ctx context.Context) (ModelSkillRuleConfig, error) {
	if s == nil || s.settingRepo == nil {
		return ModelSkillRuleConfig{ModelSkillIDs: map[string][]string{}}, nil
	}
	raw, err := s.settingRepo.GetValue(ctx, SettingKeyGlobalModelSkillRules)
	if err != nil {
		if errors.Is(err, ErrSettingNotFound) {
			return ModelSkillRuleConfig{ModelSkillIDs: map[string][]string{}}, nil
		}
		return ModelSkillRuleConfig{}, err
	}
	if strings.TrimSpace(raw) == "" {
		return ModelSkillRuleConfig{ModelSkillIDs: map[string][]string{}}, nil
	}
	var config ModelSkillRuleConfig
	if err := json.Unmarshal([]byte(raw), &config); err != nil {
		return ModelSkillRuleConfig{}, fmt.Errorf("decode global model skill rules: %w", err)
	}
	return normalizeModelSkillRuleConfig(config)
}

// UpdateGlobalModelSkillRules replaces the global model-to-Skill rules.
func (s *SettingService) UpdateGlobalModelSkillRules(ctx context.Context, input ModelSkillRuleConfig) (ModelSkillRuleConfig, error) {
	config, err := normalizeModelSkillRuleConfig(input)
	if err != nil {
		return ModelSkillRuleConfig{}, err
	}
	if s == nil || s.settingRepo == nil {
		return config, nil
	}
	s.skillAdminWriteMu.Lock()
	defer s.skillAdminWriteMu.Unlock()
	prior, err := s.GetGlobalModelSkillRules(ctx)
	if err != nil {
		return ModelSkillRuleConfig{}, err
	}
	skills, err := s.GetModelSkills(ctx)
	if err != nil {
		return ModelSkillRuleConfig{}, err
	}
	groups, err := s.modelSkillGroups(ctx)
	if err != nil {
		return ModelSkillRuleConfig{}, err
	}
	sizes := modelSkillSectionSizes(skills)
	if conflicts := collectModelSkillConflicts(groups, sizes, sizes, prior, config, true); len(conflicts) != 0 {
		return ModelSkillRuleConfig{}, conflicts[0].err()
	}
	data, err := json.Marshal(config)
	if err != nil {
		return ModelSkillRuleConfig{}, err
	}
	if err := s.settingRepo.Set(ctx, SettingKeyGlobalModelSkillRules, string(data)); err != nil {
		return ModelSkillRuleConfig{}, err
	}
	s.skillRulesCache.invalidate()
	return config, nil
}

func newModelSkillID() (string, error) {
	b := make([]byte, 12)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}

func normalizeModelSkillInput(name, filename, content string) (string, string, string, error) {
	name = strings.TrimSpace(name)
	content = strings.TrimSpace(content)
	if name == "" {
		return "", "", "", errors.New("skill name is required")
	}
	if content == "" {
		return "", "", "", errors.New("skill content is required")
	}
	if len([]byte(content)) > maxModelSkillContentBytes {
		return "", "", "", fmt.Errorf("skill content cannot exceed %d KB", maxModelSkillContentBytes/1024)
	}
	return name, strings.TrimSpace(filename), content, nil
}

func (s *SettingService) CreateModelSkill(ctx context.Context, name, filename, content string) (*ModelSkill, error) {
	name, filename, content, err := normalizeModelSkillInput(name, filename, content)
	if err != nil {
		return nil, err
	}
	id, err := newModelSkillID()
	if err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	skill := ModelSkill{ID: id, Name: name, Filename: filename, Content: content, CreatedAt: now, UpdatedAt: now}
	if err := s.editModelSkills(ctx, func(skills []ModelSkill) ([]ModelSkill, error) {
		return append(skills, skill), nil
	}, false); err != nil {
		return nil, err
	}
	return &skill, nil
}

func (s *SettingService) UpdateModelSkill(ctx context.Context, id, name, filename, content string) (*ModelSkill, error) {
	name, filename, content, err := normalizeModelSkillInput(name, filename, content)
	if err != nil {
		return nil, err
	}
	var updated ModelSkill
	err = s.editModelSkills(ctx, func(skills []ModelSkill) ([]ModelSkill, error) {
		for i := range skills {
			if skills[i].ID == id {
				skills[i].Name, skills[i].Filename, skills[i].Content = name, filename, content
				skills[i].UpdatedAt = time.Now().UTC()
				updated = skills[i]
				return skills, nil
			}
		}
		return nil, ErrSettingNotFound
	}, true)
	if err != nil {
		return nil, err
	}
	return &updated, nil
}

func (s *SettingService) DeleteModelSkill(ctx context.Context, id string) error {
	return s.editModelSkills(ctx, func(skills []ModelSkill) ([]ModelSkill, error) {
		next := slices.DeleteFunc(skills, func(skill ModelSkill) bool { return skill.ID == id })
		if len(next) == len(skills) {
			return nil, ErrSettingNotFound
		}
		return next, nil
	}, false)
}
