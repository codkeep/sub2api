package handler

import (
	"context"
	"errors"
	"time"

	"github.com/Wei-Shaw/sub2api/internal/config"
	"github.com/gin-gonic/gin"
)

const (
	compositeAccountRetryDeadlineKey   = "sub2api.composite_account_retry_deadline"
	compositeAccountRetryBudgetCode    = "account_retry_budget_exhausted"
	compositeAccountRetryBudgetMessage = "Account selection and retry budget exhausted; please retry later"
)

var errCompositeAccountRetryBudgetExhausted = errors.New(compositeAccountRetryBudgetMessage)

func startCompositeAccountRetryBudget(c *gin.Context, cfg *config.Config, isPool bool) {
	if !isPool || cfg == nil || cfg.Gateway.Scheduling.CompositeAccountRetryBudget <= 0 {
		return
	}
	if _, found := c.Get(compositeAccountRetryDeadlineKey); !found {
		c.Set(compositeAccountRetryDeadlineKey, time.Now().Add(cfg.Gateway.Scheduling.CompositeAccountRetryBudget))
	}
}

func compositeAccountRetryDeadline(c *gin.Context) time.Time {
	v, _ := c.Get(compositeAccountRetryDeadlineKey)
	deadline, _ := v.(time.Time)
	return deadline
}

func compositeAccountRetryExpired(c *gin.Context) bool {
	deadline := compositeAccountRetryDeadline(c)
	return !deadline.IsZero() && time.Until(deadline) <= 0
}

// The short context is exclusively for preparation and backoff. It must
// never be put on c.Request, used for slot lifetime, or passed to Forward.
func compositeAccountRetryContext(c *gin.Context, parent context.Context) (context.Context, context.CancelFunc) {
	if deadline := compositeAccountRetryDeadline(c); !deadline.IsZero() {
		return context.WithDeadlineCause(parent, deadline, errCompositeAccountRetryBudgetExhausted)
	}
	return parent, func() {}
}

// Some generic selections carry resolved group/model values needed for
// later attempts. Preserve those values, but keep the original request's
// lifetime (including client cancellation) after canceling the selector.
type compositeSelectionValues struct {
	context.Context
	selected context.Context
}

func (c compositeSelectionValues) Value(key any) any { return c.selected.Value(key) }

func sleepBeforeCompositeAccountRetry(c *gin.Context, delay time.Duration) bool {
	ctx, cancel := compositeAccountRetryContext(c, c.Request.Context())
	defer cancel()
	if deadline := compositeAccountRetryDeadline(c); !deadline.IsZero() && time.Until(deadline) <= delay {
		return false
	}
	return sleepWithContext(ctx, delay)
}
