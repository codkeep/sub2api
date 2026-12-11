package service

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"sync"
	"time"

	"github.com/Wei-Shaw/sub2api/internal/config"
	"github.com/google/uuid"
)

const OpenAISettlementEventVersion = 1

// OpenAISettlementEvent contains frozen prices and existing usage-row
// metadata, never the request body, raw user/provider keys, or responses.
// Keep this JSON readable by the drain process across upgrades.
type OpenAISettlementEvent struct {
	Version       int
	Command       UsageBillingCommand
	Log           UsageLog
	Platform      string
	KeyAuthDigest string
	BalanceHoldID string `json:",omitempty"`
}

type OpenAISettlementWork struct {
	Event         OpenAISettlementEvent
	Result        *UsageBillingApplyResult // nil for cache-only replay or a duplicate ledger key
	InvalidateKey bool
}

type OpenAISettlementRepository interface {
	StageOpenAISettlement(context.Context, OpenAISettlementEvent) error
	// An empty ID selects the next due event, or returns nil if none is ready.
	ApplyOpenAISettlement(context.Context, string) (*OpenAISettlementWork, error)
	FinishOpenAISettlement(context.Context, string) error
}

type openAIDurableSettlementWorker struct {
	mu      sync.Mutex
	wg      sync.WaitGroup
	cancel  context.CancelFunc
	stopped bool
}

func (w *openAIDurableSettlementWorker) stop() {
	w.mu.Lock()
	w.stopped = true
	cancel := w.cancel
	w.mu.Unlock()
	if cancel != nil {
		cancel()
		w.wg.Wait()
	}
}

func (s *OpenAIGatewayService) openAISettlementStore() OpenAISettlementRepository {
	if lanes, ok := s.usageBillingRepo.(*UsageBillingLaneCombiner); ok {
		store, _ := lanes.repo.(OpenAISettlementRepository)
		return store
	}
	store, _ := s.usageBillingRepo.(OpenAISettlementRepository)
	return store
}

type openAISettlementContextKey struct{}

type openAISettlementIdentity struct {
	id          string
	completedAt time.Time
	webSocket   bool
}

// PrepareDurableTextSettlement is called exactly once per billable result or
// WebSocket turn, before it can enter the in-memory queue. Client request IDs
// can be reused for different generations and are not money-event keys.
func (s *OpenAIGatewayService) PrepareDurableTextSettlement(ctx context.Context, result *OpenAIForwardResult, webSocket bool) (context.Context, bool) {
	if s == nil || s.cfg == nil || s.cfg.Billing.OpenAISettlementMode != config.OpenAISettlementEnabled ||
		result == nil || result.VideoCount != 0 || isForcedUsageBillingRequestID(result.RequestID) {
		return ctx, false
	}
	return context.WithValue(ctx, openAISettlementContextKey{}, openAISettlementIdentity{
		id: "oa:" + uuid.NewString(), completedAt: time.Now().UTC(), webSocket: webSocket,
	}), true
}

func (s *OpenAIGatewayService) StartOpenAISettlementRecovery(keys *APIKeyService) {
	if s == nil || s.cfg == nil || (s.cfg.Billing.OpenAISettlementMode != config.OpenAISettlementEnabled &&
		s.cfg.Billing.OpenAISettlementMode != config.OpenAISettlementDrain) {
		return
	}
	w := &s.durableSettlement
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.stopped || w.cancel != nil {
		return
	}
	repo := s.openAISettlementStore()
	if repo == nil {
		slog.Error("openai durable settlement configured without a PostgreSQL store")
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	w.cancel = cancel
	w.wg.Go(func() { s.recoverOpenAISettlements(ctx, repo, keys) })
}

func (s *OpenAIGatewayService) recoverOpenAISettlements(ctx context.Context, repo OpenAISettlementRepository, keys *APIKeyService) {
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	for ctx.Err() == nil {
		for i := 0; i < 32 && ctx.Err() == nil; i++ {
			worked, err := s.advanceOpenAISettlement(ctx, repo, "", keys, nil)
			if err != nil && ctx.Err() == nil {
				slog.Error("openai_settlement_recovery_failed", "error", err)
			}
			if !worked { // empty queue or connection-level error: wait for the next poll
				break
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (s *OpenAIGatewayService) recordDurableOpenAISettlement(ctx context.Context, identity openAISettlementIdentity, usage *UsageLog, p *postUsageBillingParams) error {
	repo := s.openAISettlementStore()
	if repo == nil {
		return fmt.Errorf("openai settlement %s: durable PostgreSQL store is unavailable", identity.id)
	}
	usage.RequestID, usage.CreatedAt = identity.id, identity.completedAt
	cmd := buildUsageBillingCommand(identity.id, usage, p)
	if cmd == nil {
		return fmt.Errorf("openai settlement %s: invalid usage billing input", identity.id)
	}
	p.DeductionKey = balanceNotifyDeductionKey(cmd.APIKeyID, cmd.RequestID)
	event := OpenAISettlementEvent{Version: OpenAISettlementEventVersion, Command: *cmd, Log: *usage, Platform: p.Platform}
	if cmd.APIKeyQuotaCost > 0 && p.APIKey.Key != "" {
		digest := sha256.Sum256([]byte(p.APIKey.Key))
		event.KeyAuthDigest = hex.EncodeToString(digest[:])
	}
	reservation := InflightReservationFromContext(ctx)
	if !identity.webSocket {
		event.BalanceHoldID = reservation.handoffHTTPBalanceHold(cmd.UserID)
	}
	// A WS reservation is session-scoped. Do not put it in a turn receipt
	// (another worker could release it while the session is still active).
	// In an uncertain turn, keep that hold until TTL after the session ends.
	keepSessionHold := func() {
		if identity.webSocket && reservation != nil {
			reservation.keepBalanceHold.Store(true)
		}
	}
	stageCtx, cancelStage := context.WithTimeout(ctx, 3*time.Second)
	err := repo.StageOpenAISettlement(stageCtx, event)
	cancelStage()
	if err != nil {
		// A lost INSERT reply is ambiguous. Never fall back to a different
		// legacy key or publish a misleading zero-cost log row.
		keepSessionHold()
		return fmt.Errorf("openai settlement %s: durable receipt not confirmed: %w", identity.id, err)
	}
	keys, _ := p.APIKeyService.(*APIKeyService)
	worked, err := s.advanceOpenAISettlement(ctx, repo, identity.id, keys, p)
	if err != nil || !worked {
		keepSessionHold()
	}
	if err != nil {
		return fmt.Errorf("openai settlement %s: receipt stored, recovery pending: %w", identity.id, err)
	}
	return nil
}

func (s *OpenAIGatewayService) advanceOpenAISettlement(ctx context.Context, repo OpenAISettlementRepository, id string, keys *APIKeyService, inline *postUsageBillingParams) (bool, error) {
	applyCtx, cancelApply := context.WithTimeout(ctx, 3*time.Second)
	work, err := repo.ApplyOpenAISettlement(applyCtx, id)
	cancelApply()
	if err != nil || work == nil {
		return false, err
	}
	event := &work.Event
	cmd := &event.Command
	id = cmd.RequestID
	if s.deferredService != nil {
		s.deferredService.ScheduleLastUsedUpdate(cmd.AccountID)
	}
	// Notifications remain best-effort (as before) and are never duplicated by
	// recovery. A process crash can lose a notification, not a committed charge.
	if work.Result != nil && inline != nil && !inline.SimpleModeKeyRateLimitOnly && s.balanceNotifyService != nil {
		s.balanceNotifyService.submitUsageNotifications(inline, s.billingDeps(), work.Result)
	}
	cacheCtx, cancelCache := context.WithTimeout(ctx, 3*time.Second)
	defer cancelCache()
	if err := s.reconcileOpenAISettlementCache(cacheCtx, work, keys); err != nil {
		return true, fmt.Errorf("settlement %s reconcile: %w", id, err)
	}
	if err := repo.FinishOpenAISettlement(cacheCtx, id); err != nil {
		return true, fmt.Errorf("settlement %s confirm reconciliation: %w", id, err)
	}
	return true, nil
}

func (s *OpenAIGatewayService) reconcileOpenAISettlementCache(ctx context.Context, work *OpenAISettlementWork, keys *APIKeyService) error {
	event := &work.Event
	cmd := &event.Command
	billing := s.billingCacheService
	var err error
	if billing != nil {
		if cmd.BalanceCost > 0 {
			err = errors.Join(err, billing.InvalidateUserBalance(ctx, cmd.UserID))
			if event.Platform != "" && billing.cache != nil {
				err = errors.Join(err, billing.cache.DeleteUserPlatformQuotaCache(ctx, cmd.UserID, event.Platform))
			}
		}
		if cmd.SubscriptionCost > 0 && event.Log.GroupID != nil {
			err = errors.Join(err, billing.InvalidateSubscription(ctx, cmd.UserID, *event.Log.GroupID))
		}
		if cmd.APIKeyRateLimitCost > 0 {
			err = errors.Join(err, billing.InvalidateAPIKeyRateLimit(ctx, cmd.APIKeyID))
		}
	}
	if work.InvalidateKey && event.KeyAuthDigest != "" {
		if keys == nil {
			return errors.Join(err, errors.New("key auth cache invalidator unavailable"))
		}
		err = errors.Join(err, keys.invalidateAuthCacheDigest(ctx, event.KeyAuthDigest))
	}
	if err == nil && event.BalanceHoldID != "" {
		if billing == nil {
			return errors.New("billing cache is required for settlement hold reconciliation")
		}
		cache, ok := billing.cache.(InflightBalanceReservationCache)
		if !ok {
			return errors.New("reservation cache is required for settlement hold reconciliation")
		}
		err = cache.ReleaseInflightBalance(ctx, cmd.UserID, event.BalanceHoldID)
	}
	return err
}
