//go:build integration

package repository

import (
	"github.com/Wei-Shaw/sub2api/internal/pkg/pagination"
	"github.com/Wei-Shaw/sub2api/internal/service"
)

func (s *AccountRepoSuite) TestListWithFilters_SubscriptionTier() {
	pro := mustCreateAccount(s.T(), s.client, &service.Account{
		Name:        "tier-filter-01-pro",
		Platform:    service.PlatformOpenAI,
		Credentials: map[string]any{"plan_type": "ChatGPT_Pro"},
	})
	shadow := mustCreateAccount(s.T(), s.client, &service.Account{
		Name:            "tier-filter-02-shadow",
		Platform:        service.PlatformOpenAI,
		ParentAccountID: &pro.ID,
		QuotaDimension:  service.QuotaDimensionSpark,
	})
	proLite := mustCreateAccount(s.T(), s.client, &service.Account{
		Name:        "tier-filter-03-pro-lite",
		Platform:    service.PlatformOpenAI,
		Credentials: map[string]any{"plan_type": "pro_lite"},
	})
	unset := mustCreateAccount(s.T(), s.client, &service.Account{
		Name:     "tier-filter-04-unset",
		Platform: service.PlatformOpenAI,
	})
	grok := mustCreateAccount(s.T(), s.client, &service.Account{
		Name:        "tier-filter-05-grok-pro",
		Platform:    service.PlatformGrok,
		Credentials: map[string]any{"subscription_tier": "Pro"},
	})

	for _, tc := range []struct {
		name     string
		platform string
		tier     string
		page     int
		pageSize int
		total    int64
		ids      []int64
	}{
		{name: "named tier before pagination", tier: "openai:pro", page: 1, pageSize: 1, total: 2, ids: []int64{pro.ID}},
		{name: "inherited tier on next page", tier: "openai:pro", page: 2, pageSize: 1, total: 2, ids: []int64{shadow.ID}},
		{name: "different OpenAI SKU", tier: "openai:prolite", page: 1, pageSize: 10, total: 1, ids: []int64{proLite.ID}},
		{name: "unset with platform filter", platform: service.PlatformOpenAI, tier: "__unset__", page: 1, pageSize: 10, total: 1, ids: []int64{unset.ID}},
		{name: "Grok tier", tier: "grok:pro", page: 1, pageSize: 10, total: 1, ids: []int64{grok.ID}},
		{name: "no Grok tier matches", tier: "grok:free", page: 1, pageSize: 10, ids: []int64{}},
		{name: "cleared tier", page: 1, pageSize: 10, total: 5, ids: []int64{pro.ID, shadow.ID, proLite.ID, unset.ID, grok.ID}},
	} {
		s.Run(tc.name, func() {
			accounts, result, err := s.repo.ListWithFilters(s.ctx, pagination.PaginationParams{
				Page: tc.page, PageSize: tc.pageSize, SortBy: "name", SortOrder: "asc",
			}, tc.platform, "", "", "tier-filter-", 0, "", tc.tier)
			s.Require().NoError(err)
			s.Require().Equal(tc.total, result.Total)
			ids := make([]int64, 0, len(accounts))
			for _, account := range accounts {
				ids = append(ids, account.ID)
			}
			s.Require().Equal(tc.ids, ids)
		})
	}
}
