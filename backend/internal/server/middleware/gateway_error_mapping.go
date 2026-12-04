package middleware

import (
	"errors"
	"net/http"

	pkgerrors "github.com/Wei-Shaw/sub2api/internal/pkg/errors"
	"github.com/Wei-Shaw/sub2api/internal/service"
	"github.com/gin-gonic/gin"
)

const (
	SubscriptionLimitErrorType = "subscription_error"
	SubscriptionLimitErrorCode = "USAGE_LIMIT_EXCEEDED"
)

func mapGatewayLocalError(c *gin.Context, status int, code, message string) (int, string) {
	return service.ApplyLocalErrorPassthroughRule(c, gatewayErrorMappingPlatform(c), status, code, message)
}

// MapSubscriptionLimitError matches local subscription limits identically at ingress and billing rechecks.
// matchCode preserves each protocol's existing generic matcher; reason distinguishes the billing window.
func MapSubscriptionLimitError(c *gin.Context, err error, matchCode string) (status int, message string, ok bool) {
	var limit *pkgerrors.ApplicationError
	switch {
	case errors.Is(err, service.ErrDailyLimitExceeded):
		limit = service.ErrDailyLimitExceeded
	case errors.Is(err, service.ErrWeeklyLimitExceeded):
		limit = service.ErrWeeklyLimitExceeded
	case errors.Is(err, service.ErrMonthlyLimitExceeded):
		limit = service.ErrMonthlyLimitExceeded
	default:
		return 0, "", false
	}
	status, message = service.ApplyLocalErrorPassthroughRuleWithReason(
		c, subscriptionLimitMappingPlatform(c), http.StatusTooManyRequests, matchCode, limit.Reason, limit.Message,
	)
	return status, message, true
}

// Subscription limits belong to the authenticated group, not the selected
// upstream. A Composite target is not yet known at authentication, so use the
// same group scope at both stages. Forced routes keep their fixed platform.
func subscriptionLimitMappingPlatform(c *gin.Context) string {
	if c == nil {
		return ""
	}
	if platform, forced := GetForcePlatformFromContext(c); forced && platform != "" {
		return platform
	}
	return gatewayErrorMappingGroupPlatform(c)
}

func gatewayErrorMappingGroupPlatform(c *gin.Context) string {
	apiKey, ok := GetAPIKeyFromContext(c)
	if !ok || apiKey == nil {
		apiKey, _ = GetOpsFallbackAPIKey(c)
	}
	if apiKey != nil && apiKey.Group != nil {
		return apiKey.Group.Platform
	}
	return ""
}

func gatewayErrorMappingPlatform(c *gin.Context) string {
	if c == nil {
		return ""
	}
	platform, forced := GetForcePlatformFromContext(c)
	if !forced && c.Request != nil {
		platform, _ = service.ResolvedTargetPlatformFromContext(c.Request.Context())
	}
	if platform == "" {
		platform = gatewayErrorMappingGroupPlatform(c)
	}
	// 无效 Key 无法确定分组平台，只匹配适用于所有平台的规则。
	return platform
}
