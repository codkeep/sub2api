package service

import (
	"context"
	"fmt"
	"time"

	coderws "github.com/coder/websocket"
)

func openAIWSReconnectDeadline(startedAt time.Time, budget time.Duration) time.Time {
	if budget <= 0 {
		return time.Time{}
	}
	return startedAt.Add(budget)
}

func openAIWSReconnectCanStart(deadline time.Time, backoff time.Duration) bool {
	return deadline.IsZero() || time.Until(deadline) > backoff
}

// The reconnect window bounds dialing and waiting for a lease, not writing
// the request or reading the response on a successfully acquired connection.
func openAIWSConnectionAcquireContext(ctx context.Context, timeout time.Duration, retryDeadline time.Time) (context.Context, context.CancelFunc) {
	deadline := time.Now().Add(timeout)
	if !retryDeadline.IsZero() && retryDeadline.Before(deadline) {
		deadline = retryDeadline
	}
	return context.WithDeadline(ctx, deadline)
}

// OpenAIWSIngressRetryWindow is shared by handler failover and native/bridge
// ingress retries. Only the synchronous ingress owner advances it; the
// passthrough relay cannot migrate a later turn to another account.
type OpenAIWSIngressRetryWindow struct {
	retryBudget       time.Duration
	preparationBudget time.Duration
	retryDeadline     time.Time
	prepareDeadline   time.Time
	retrying          bool
}

func (s *OpenAIGatewayService) NewOpenAIWSIngressRetryWindow(compositePool bool) *OpenAIWSIngressRetryWindow {
	w := &OpenAIWSIngressRetryWindow{retryBudget: s.openAIWSRetryTotalBudget()}
	if compositePool && s != nil && s.cfg != nil {
		w.preparationBudget = s.cfg.Gateway.Scheduling.CompositeAccountRetryBudget
	}
	w.startTurn(time.Now())
	return w
}

func (w *OpenAIWSIngressRetryWindow) startTurn(now time.Time) {
	w.retrying = false
	w.prepareDeadline = openAIWSReconnectDeadline(now, w.preparationBudget)
	w.retryDeadline = openAIWSEarlierDeadline(openAIWSReconnectDeadline(now, w.retryBudget), w.prepareDeadline)
}

func openAIWSEarlierDeadline(a, b time.Time) time.Time {
	if a.IsZero() || (!b.IsZero() && b.Before(a)) {
		return b
	}
	return a
}

// BeginRetry keeps the original deadline even when another account is selected.
func (w *OpenAIWSIngressRetryWindow) BeginRetry() { w.retrying = true }

func (w *OpenAIWSIngressRetryWindow) CanRetryAfter(delay time.Duration) bool {
	return openAIWSReconnectCanStart(w.retryDeadline, delay)
}

func (w *OpenAIWSIngressRetryWindow) preparationDeadline() time.Time {
	if w.retrying {
		return w.retryDeadline
	}
	return w.prepareDeadline
}

func (w *OpenAIWSIngressRetryWindow) PreparationExpired() bool {
	return !openAIWSReconnectCanStart(w.preparationDeadline(), 0)
}

// PreparationContext is for selection, admission and connection acquisition,
// never for the generation or for the lifetime of the acquired resources.
func (w *OpenAIWSIngressRetryWindow) PreparationContext(ctx context.Context) (context.Context, context.CancelFunc) {
	if deadline := w.preparationDeadline(); !deadline.IsZero() {
		return context.WithDeadline(ctx, deadline)
	}
	return ctx, func() {}
}

func (s *OpenAIGatewayService) runOpenAIWSBeforeTurn(ctx context.Context, w *OpenAIWSIngressRetryWindow, hooks *OpenAIWSIngressHooks, turn int) error {
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if w.PreparationExpired() {
		return s.openAIWSRetryBudgetExhausted()
	}
	if hooks == nil || hooks.BeforeTurn == nil {
		return nil
	}
	prepareCtx, cancel := w.PreparationContext(ctx)
	err := hooks.BeforeTurn(prepareCtx, turn)
	cancel()
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if w.PreparationExpired() {
		return s.openAIWSRetryBudgetExhausted()
	}
	return err
}

func (s *OpenAIGatewayService) openAIWSRetryBudgetExhausted() error {
	s.recordOpenAIWSRetryExhausted()
	return NewOpenAIWSClientCloseError(coderws.StatusTryAgainLater, "upstream websocket retry budget exhausted", ErrOpenAIWSRetryBudgetExhausted)
}

// ErrOpenAIWSRetryBudgetExhausted is a local budget, not account health.
var ErrOpenAIWSRetryBudgetExhausted = fmt.Errorf("upstream websocket retry budget exhausted: %w", context.DeadlineExceeded)
