package service

import (
	"context"
	"fmt"
	"slices"
	"strings"

	infraerrors "github.com/Wei-Shaw/sub2api/internal/pkg/errors"
	"github.com/Wei-Shaw/sub2api/internal/pkg/pagination"
)

// ModelSkillBudgetConflict describes the effective, deduplicated prompt without
// returning any configured Skill content. An empty model denotes the fallback.
type ModelSkillBudgetConflict struct {
	GroupID   int64  `json:"group_id"`
	GroupName string `json:"group_name"`
	Model     string `json:"model"`
	Bytes     int    `json:"bytes"`
}

func (c ModelSkillBudgetConflict) err() error {
	group := "global"
	if c.GroupName != "" {
		group = fmt.Sprintf("group %q", c.GroupName)
	}
	model := c.Model
	if model == "" {
		model = "default / *"
	}
	return infraerrors.BadRequest("MODEL_SKILLS_BUDGET_EXCEEDED", fmt.Sprintf("%s, model %q: configured Skills use %d bytes (limit %d); reduce the selected Skills", group, model, c.Bytes, maxModelSkillsInjectionBytes))
}

func modelSkillSectionBytes(name, content string) int {
	return len("## \n\n\n") + len(name) + len(content)
}

func groupSkillRules(group *Group) ModelSkillRuleConfig {
	if group == nil {
		return ModelSkillRuleConfig{}
	}
	return ModelSkillRuleConfig{DefaultSkillIDs: group.DefaultSkillIDs, ModelSkillIDs: group.ModelSkillIDs}
}

func (r ModelSkillRuleConfig) hasSkills() bool {
	return len(r.DefaultSkillIDs) > 0 || len(r.ModelSkillIDs) > 0
}

func modelSkillSectionSizes(skills []ModelSkill) map[string]int {
	sizes := make(map[string]int, len(skills))
	for _, skill := range skills {
		if content := strings.TrimSpace(skill.Content); content != "" {
			sizes[skill.ID] = modelSkillSectionBytes(strings.TrimSpace(skill.Name), content)
		}
	}
	return sizes
}

func combinedSkillBytes(sizes map[string]int, global, group ModelSkillRuleConfig, model string) int {
	ids := appendUniqueModelSkillIDs(nil, resolveModelSkillIDs(global.DefaultSkillIDs, global.ModelSkillIDs, model)...)
	ids = appendUniqueModelSkillIDs(ids, resolveModelSkillIDs(group.DefaultSkillIDs, group.ModelSkillIDs, model)...)
	size := 0
	for _, id := range ids {
		size += sizes[id]
	}
	if size > 0 {
		size += len(modelSkillsInjectionHeader)
	}
	return size
}

// Exact-model overrides and the fallback are the entire input partition. Check
// both old and new override keys: removing a rule can expose a larger fallback.
func modelSkillBudgetConflicts(group *Group, oldSizes, sizes map[string]int, oldGlobal, global, oldGroup, nextGroup ModelSkillRuleConfig) []ModelSkillBudgetConflict {
	names := map[string]struct{}{"": {}}
	for _, rules := range []ModelSkillRuleConfig{oldGlobal, global, oldGroup, nextGroup} {
		for name := range rules.ModelSkillIDs {
			if name != "*" {
				names[name] = struct{}{}
			}
		}
	}
	models := make([]string, 0, len(names))
	for name := range names {
		models = append(models, name)
	}
	slices.Sort(models)
	var conflicts []ModelSkillBudgetConflict
	for _, model := range models {
		size := combinedSkillBytes(sizes, global, nextGroup, model)
		if size <= maxModelSkillsInjectionBytes || size <= combinedSkillBytes(oldSizes, oldGlobal, oldGroup, model) {
			continue
		}
		c := ModelSkillBudgetConflict{Model: model, Bytes: size}
		if group != nil {
			c.GroupID, c.GroupName = group.ID, group.Name
		}
		conflicts = append(conflicts, c)
	}
	return conflicts
}

func (s *SettingService) modelSkillGroups(ctx context.Context) ([]Group, error) {
	reader, ok := s.defaultSubGroupReader.(interface {
		List(context.Context, pagination.PaginationParams) ([]Group, *pagination.PaginationResult, error)
	})
	if !ok {
		return nil, nil
	}
	var groups []Group
	for page := 1; ; page++ {
		batch, info, err := reader.List(ctx, pagination.PaginationParams{Page: page, PageSize: 200, SortBy: "id", SortOrder: pagination.SortOrderAsc})
		if err != nil {
			return nil, err
		}
		for _, g := range batch {
			if groupSkillRules(&g).hasSkills() {
				groups = append(groups, g)
			}
		}
		if len(batch) == 0 || info == nil || page >= info.Pages {
			return groups, nil
		}
	}
}

func collectModelSkillConflicts(groups []Group, oldSizes, sizes map[string]int, oldRules, rules ModelSkillRuleConfig, firstOnly bool) []ModelSkillBudgetConflict {
	conflicts := modelSkillBudgetConflicts(nil, oldSizes, sizes, oldRules, rules, ModelSkillRuleConfig{}, ModelSkillRuleConfig{})
	for i := range groups {
		if firstOnly && len(conflicts) != 0 {
			break
		}
		group := &groups[i]
		groupRules := groupSkillRules(group)
		conflicts = append(conflicts, modelSkillBudgetConflicts(group, oldSizes, sizes, oldRules, rules, groupRules, groupRules)...)
	}
	return conflicts
}

func (s *SettingService) ModelSkillBudgetConflicts(ctx context.Context, rules ModelSkillRuleConfig) ([]ModelSkillBudgetConflict, error) {
	skills, err := s.GetModelSkills(ctx)
	if err != nil {
		return nil, err
	}
	groups, err := s.modelSkillGroups(ctx)
	if err != nil {
		return nil, err
	}
	return collectModelSkillConflicts(groups, nil, modelSkillSectionSizes(skills), ModelSkillRuleConfig{}, rules, false), nil
}

func (s *SettingService) validateGroupSkillBudget(ctx context.Context, group *Group, prior ModelSkillRuleConfig) error {
	if !groupSkillRules(group).hasSkills() {
		return nil
	}
	rules, err := s.GetGlobalModelSkillRules(ctx)
	if err != nil {
		return err
	}
	skills, err := s.GetModelSkills(ctx)
	if err != nil {
		return err
	}
	sizes := modelSkillSectionSizes(skills)
	if conflicts := modelSkillBudgetConflicts(group, sizes, sizes, rules, rules, prior, groupSkillRules(group)); len(conflicts) > 0 {
		return conflicts[0].err()
	}
	return nil
}
