//go:build unit

package middleware

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/Wei-Shaw/sub2api/internal/model"
	"github.com/Wei-Shaw/sub2api/internal/service"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
)

type compositeQuotaRuleRepo struct {
	service.ErrorPassthroughRepository
	rule *model.ErrorPassthroughRule
}

func (r compositeQuotaRuleRepo) List(_ context.Context) ([]*model.ErrorPassthroughRule, error) {
	return []*model.ErrorPassthroughRule{r.rule}, nil
}

func TestSubscriptionLimitCompositeScopeDoesNotChangeAfterTargetResolution(t *testing.T) {
	c, _ := gin.CreateTestContext(httptest.NewRecorder())
	c.Request = httptest.NewRequest(http.MethodPost, "/v1/chat/completions", nil)
	message := "Audit: daily quota exhausted"
	rule := &model.ErrorPassthroughRule{
		Enabled: true, MatchMode: "all", ErrorCodes: []int{429}, Keywords: []string{"DAILY_LIMIT_EXCEEDED"},
		Platforms: []string{service.PlatformOpenAI}, PassthroughCode: true, PassthroughBody: false, CustomMessage: &message,
	}
	service.BindErrorPassthroughService(c, service.NewErrorPassthroughService(compositeQuotaRuleRepo{rule: rule}, nil))
	SetOpsFallbackAPIKey(c, &service.APIKey{Group: &service.Group{Platform: service.PlatformComposite}})
	status, ingress, ok := MapSubscriptionLimitError(c, service.ErrDailyLimitExceeded, SubscriptionLimitErrorCode)
	require.True(t, ok)
	require.Equal(t, http.StatusTooManyRequests, status)
	require.Equal(t, service.ErrDailyLimitExceeded.Message, ingress)
	c.Request = c.Request.WithContext(service.WithResolvedTargetPlatform(c.Request.Context(), service.PlatformOpenAI))
	status, recheck, ok := MapSubscriptionLimitError(c, service.ErrDailyLimitExceeded, SubscriptionLimitErrorCode)
	require.True(t, ok)
	require.Equal(t, http.StatusTooManyRequests, status)
	require.Equal(t, ingress, recheck)

	// An unscoped rule still works at both stages. Explicitly forced routes
	// retain their known platform, even before model routing.
	ForcePlatform(service.PlatformOpenAI)(c)
	_, forced, _ := MapSubscriptionLimitError(c, service.ErrDailyLimitExceeded, SubscriptionLimitErrorCode)
	require.Equal(t, message, forced)
	c, _ = gin.CreateTestContext(httptest.NewRecorder())
	c.Request = httptest.NewRequest(http.MethodPost, "/v1/chat/completions", nil)
	SetOpsFallbackAPIKey(c, &service.APIKey{Group: &service.Group{Platform: service.PlatformComposite}})
	unscoped := *rule
	unscoped.Platforms = nil
	service.BindErrorPassthroughService(c, service.NewErrorPassthroughService(compositeQuotaRuleRepo{rule: &unscoped}, nil))
	_, before, _ := MapSubscriptionLimitError(c, service.ErrDailyLimitExceeded, SubscriptionLimitErrorCode)
	c.Request = c.Request.WithContext(service.WithResolvedTargetPlatform(c.Request.Context(), service.PlatformOpenAI))
	_, after, _ := MapSubscriptionLimitError(c, service.ErrDailyLimitExceeded, SubscriptionLimitErrorCode)
	require.Equal(t, message, before)
	require.Equal(t, before, after)
}
