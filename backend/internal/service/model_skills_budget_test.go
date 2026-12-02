//go:build unit

package service

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	infraerrors "github.com/Wei-Shaw/sub2api/internal/pkg/errors"
	"github.com/Wei-Shaw/sub2api/internal/pkg/pagination"
	"github.com/stretchr/testify/require"
)

type budgetGroupReader struct {
	GroupRepository
	group Group
}

func (r budgetGroupReader) List(context.Context, pagination.PaginationParams) ([]Group, *pagination.PaginationResult, error) {
	return []Group{r.group}, &pagination.PaginationResult{Pages: 1}, nil
}

func TestModelSkillsBudgetRejectsNewConflictsAndExposesLegacyOnes(t *testing.T) {
	ctx := context.Background()
	group := Group{ID: 5, Name: "group A", ModelSkillIDs: map[string][]string{"exact": {"b"}, "*": {"a"}}}
	skills := []ModelSkill{{ID: "a", Name: "A", Content: strings.Repeat("a", maxModelSkillContentBytes)}, {ID: "b", Name: "B", Content: strings.Repeat("b", maxModelSkillContentBytes)}}
	catalog, err := json.Marshal(skills)
	require.NoError(t, err)
	repo := &modelSkillsProbeSettingRepo{values: map[string]string{SettingKeyModelSkills: string(catalog)}}
	s := &SettingService{settingRepo: repo}
	s.SetDefaultSubscriptionGroupReader(budgetGroupReader{group: group})
	rules := ModelSkillRuleConfig{DefaultSkillIDs: []string{"a"}}
	_, err = s.UpdateGlobalModelSkillRules(ctx, rules)
	require.Equal(t, "MODEL_SKILLS_BUDGET_EXCEEDED", infraerrors.Reason(err))
	require.Contains(t, infraerrors.Message(err), `group "group A", model "exact"`)
	require.Empty(t, repo.values[SettingKeyGlobalModelSkillRules])
	require.NoError(t, s.validateGroupSkillBudget(ctx, &group, ModelSkillRuleConfig{}))

	// Load an already persisted legacy conflict, without changing or silently bypassing its instructions.
	old, err := json.Marshal(rules)
	require.NoError(t, err)
	repo.values[SettingKeyGlobalModelSkillRules] = string(old)
	conflicts, err := s.ModelSkillBudgetConflicts(ctx, rules)
	require.NoError(t, err)
	require.Equal(t, []ModelSkillBudgetConflict{{GroupID: 5, GroupName: "group A", Model: "exact", Bytes: len(modelSkillsInjectionHeader) + 2*modelSkillSectionBytes("A", skills[0].Content)}}, conflicts)
	req := []byte(`{"model":"exact","input":"hello"}`)
	_, err = s.ApplyGroupDefaultSkills(ctx, &group, "responses", "exact", req)
	require.ErrorIs(t, err, ErrModelSkillsBudgetExceeded)
	same, err := s.ApplyGroupDefaultSkills(WithChannelMonitorProbe(ctx), &group, "responses", "exact", req)
	require.NoError(t, err)
	require.Equal(t, req, same)
	_, err = s.UpdateModelSkill(ctx, "b", "B a little longer", "", skills[1].Content)
	require.ErrorContains(t, err, "exact")
	require.Equal(t, string(catalog), repo.values[SettingKeyModelSkills])
	_, err = s.UpdateModelSkill(ctx, "b", "B", "", "small")
	require.NoError(t, err)
	conflicts, err = s.ModelSkillBudgetConflicts(ctx, rules)
	require.NoError(t, err)
	require.Empty(t, conflicts)
	_, err = s.ApplyGroupDefaultSkills(ctx, &group, "responses", "exact", req)
	require.NoError(t, err)
}

func TestModelSkillsBudgetRuleRemovalDoesNotExposeOversizedFallback(t *testing.T) {
	sizes := map[string]int{"a": maxModelSkillContentBytes, "b": maxModelSkillContentBytes}
	prior := ModelSkillRuleConfig{ModelSkillIDs: map[string][]string{"exact": {"b"}, "*": {"a"}}}
	next := ModelSkillRuleConfig{ModelSkillIDs: map[string][]string{"*": {"a"}}}
	group := ModelSkillRuleConfig{ModelSkillIDs: map[string][]string{"exact": {"b"}}}
	conflicts := modelSkillBudgetConflicts(nil, sizes, sizes, prior, next, group, group)
	require.Len(t, conflicts, 1)
	require.Equal(t, "exact", conflicts[0].Model)
}
