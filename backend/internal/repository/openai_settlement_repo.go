package repository

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/Wei-Shaw/sub2api/internal/service"
)

var _ service.OpenAISettlementRepository = (*usageBillingRepository)(nil)

// The existing billing ledger is the final dedup tombstone even after the
// receipt is removed. Its digest covers the entire immutable event.
func (r *usageBillingRepository) StageOpenAISettlement(ctx context.Context, event service.OpenAISettlementEvent) error {
	if event.Version != service.OpenAISettlementEventVersion || event.Command.RequestID == "" ||
		event.Command.RequestID != event.Log.RequestID || event.Command.APIKeyID != event.Log.APIKeyID ||
		event.Command.UserID != event.Log.UserID || event.Command.AccountID != event.Log.AccountID || event.Log.CreatedAt.IsZero() {
		return errors.New("invalid OpenAI settlement event")
	}
	payload, err := json.Marshal(event)
	if err != nil {
		return err
	}
	sum := sha256.Sum256(payload)
	var id string
	err = r.db.QueryRowContext(ctx, `
		INSERT INTO openai_settlement_outbox (event_id, payload, fingerprint)
		VALUES ($1, $2::jsonb, $3)
		ON CONFLICT (event_id) DO UPDATE SET fingerprint = EXCLUDED.fingerprint
		WHERE openai_settlement_outbox.fingerprint = EXCLUDED.fingerprint
		RETURNING event_id
	`, event.Command.RequestID, string(payload), hex.EncodeToString(sum[:])).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return service.ErrUsageBillingRequestConflict
	}
	return err
}

// Claim one due receipt by ID or via the due index. Charging and the usage row
// commit together. Cache reconciliation runs outside the transaction; a crash
// after COMMIT leaves the applied receipt eligible for cache-only replay.
func (r *usageBillingRepository) ApplyOpenAISettlement(ctx context.Context, id string) (_ *service.OpenAISettlementWork, err error) {
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	var picked string
	var wasApplied bool
	defer func() {
		_ = tx.Rollback()
		if err == nil || picked == "" {
			return
		}
		backoffCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), time.Second)
		defer cancel()
		// Guard against a racing recovery and uncertain COMMIT. Never move the
		// event back to pending or shorten the successful cache-phase lease.
		_, backoffErr := r.db.ExecContext(backoffCtx, `
			UPDATE openai_settlement_outbox
			SET attempts = attempts + 1, next_attempt_at = now() + make_interval(secs => LEAST(60, attempts + 1))
			WHERE event_id = $1 AND (applied_at IS NOT NULL) = $2 AND next_attempt_at <= now()
		`, picked, wasApplied)
		if backoffErr != nil {
			err = errors.Join(err, fmt.Errorf("defer settlement retry: %w", backoffErr))
		}
		err = fmt.Errorf("settlement %s: %w", picked, err)
	}()

	const pick = `SELECT event_id, payload, fingerprint, applied_at IS NOT NULL, invalidate_key
		FROM openai_settlement_outbox WHERE next_attempt_at <= now() `
	var row *sql.Row
	if id == "" {
		row = tx.QueryRowContext(ctx, pick+`ORDER BY next_attempt_at, event_id LIMIT 1 FOR UPDATE SKIP LOCKED`)
	} else {
		row = tx.QueryRowContext(ctx, pick+`AND event_id=$1 FOR UPDATE SKIP LOCKED`, id)
	}
	var payload []byte
	var fingerprint string
	var work service.OpenAISettlementWork
	if err := row.Scan(&picked, &payload, &fingerprint, &wasApplied, &work.InvalidateKey); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, nil
		}
		return nil, err
	}
	if err := json.Unmarshal(payload, &work.Event); err != nil {
		return nil, err
	}
	if work.Event.Version != service.OpenAISettlementEventVersion || work.Event.Command.RequestID != picked {
		return nil, errors.New("unsupported OpenAI settlement event")
	}
	if !wasApplied {
		cmd := work.Event.Command
		cmd.RequestFingerprint = fingerprint
		claimed, err := r.claimUsageBillingKey(ctx, tx, &cmd)
		if err != nil {
			return nil, err
		}
		if claimed {
			work.Result = &service.UsageBillingApplyResult{Applied: true}
			if err := r.applyUsageBillingEffects(ctx, tx, &cmd, work.Result); err != nil {
				return nil, err
			}
			if work.Event.Platform != "" && cmd.BalanceCost > 0 {
				if err := applyOpenAISettlementPlatformQuota(ctx, tx, &cmd, work.Event.Platform, work.Event.Log.CreatedAt); err != nil {
					return nil, err
				}
			}
			usageRepo := &usageLogRepository{}
			inserted, err := usageRepo.createSingle(ctx, tx, &work.Event.Log)
			if err != nil {
				return nil, err
			}
			if !inserted {
				return nil, service.ErrUsageBillingRequestConflict
			}
			work.InvalidateKey = work.Result.APIKeyQuotaExhausted
		}
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE openai_settlement_outbox
		SET applied_at = COALESCE(applied_at, now()), invalidate_key = $2, next_attempt_at = statement_timestamp() + INTERVAL '15 seconds'
		WHERE event_id=$1
	`, picked, work.InvalidateKey); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return &work, nil
}

func (r *usageBillingRepository) FinishOpenAISettlement(ctx context.Context, id string) error {
	_, err := r.db.ExecContext(ctx, `DELETE FROM openai_settlement_outbox WHERE event_id=$1 AND applied_at IS NOT NULL`, id)
	return err
}
