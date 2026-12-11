//go:build integration

package repository

import (
	"context"
	"fmt"
	"sync"
	"testing"
	"time"

	"github.com/Wei-Shaw/sub2api/internal/pkg/timezone"
	"github.com/Wei-Shaw/sub2api/internal/service"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
)

// Each cost is distinct so a cross-dimension pricing error cannot pass the
// reconciliation, even when the aggregate ledger and log counts match.
func durableEventFixture(t *testing.T, subscription bool) service.OpenAISettlementEvent {
	t.Helper()
	client := testEntClient(t)
	u := mustCreateUser(t, client, &service.User{Balance: 10})
	g := mustCreateGroup(t, client, &service.Group{Name: "oa05-" + uuid.NewString(), Platform: service.PlatformOpenAI, RateMultiplier: 1})
	k := mustCreateApiKey(t, client, &service.APIKey{Key: "sk-oa05-" + uuid.NewString(), UserID: u.ID, GroupID: &g.ID, Quota: 1, RateLimit5h: 5, RateLimit1d: 5, RateLimit7d: 5})
	a := mustCreateAccount(t, client, &service.Account{Name: "oa05-" + uuid.NewString(), Platform: service.PlatformOpenAI, Type: service.AccountTypeAPIKey,
		Extra: map[string]any{"quota_limit": 20., "quota_daily_limit": 20., "quota_weekly_limit": 20.}})
	cmd := service.UsageBillingCommand{RequestID: "oa:" + uuid.NewString(), UserID: u.ID, APIKeyID: k.ID, AccountID: a.ID,
		AccountType: a.Type, Model: "gpt-5.4", InputTokens: 11, OutputTokens: 4,
		BalanceCost: 0.25, APIKeyQuotaCost: 1, APIKeyRateLimitCost: 0.4, AccountQuotaCost: 0.5,
		AccountQuotaHasDailyLimit: true, AccountQuotaHasWeeklyLimit: true}
	if subscription {
		sub := mustCreateSubscription(t, client, &service.UserSubscription{UserID: u.ID, GroupID: g.ID})
		cmd.BalanceCost, cmd.SubscriptionCost, cmd.SubscriptionID = 0, 0.25, &sub.ID
		cmd.BillingType = service.BillingTypeSubscription
	}
	log := service.UsageLog{RequestID: cmd.RequestID, UserID: u.ID, APIKeyID: k.ID, AccountID: a.ID, GroupID: &g.ID,
		Model: cmd.Model, InputTokens: cmd.InputTokens, OutputTokens: cmd.OutputTokens, ActualCost: 0.25, TotalCost: 0.5,
		BillingType: cmd.BillingType, SubscriptionID: cmd.SubscriptionID, RateMultiplier: 1, CreatedAt: time.Now().UTC()}
	cmd.Normalize()
	return service.OpenAISettlementEvent{Version: service.OpenAISettlementEventVersion, Command: cmd, Log: log, Platform: service.PlatformOpenAI}
}

func assertDurableEventSQL(t *testing.T, e service.OpenAISettlementEvent, n int) {
	t.Helper()
	ctx, cmd := t.Context(), e.Command
	var logs, ledger int
	var cost, wallet, keyQuota, key5h, key1d, key7d, account, daily, weekly float64
	require.NoError(t, integrationDB.QueryRowContext(ctx, `SELECT COUNT(*), COALESCE(SUM(actual_cost),0) FROM usage_logs WHERE request_id=$1 AND api_key_id=$2`, cmd.RequestID, cmd.APIKeyID).Scan(&logs, &cost))
	require.NoError(t, integrationDB.QueryRowContext(ctx, `SELECT COUNT(*) FROM usage_billing_dedup WHERE request_id=$1 AND api_key_id=$2`, cmd.RequestID, cmd.APIKeyID).Scan(&ledger))
	require.NoError(t, integrationDB.QueryRowContext(ctx, `SELECT balance FROM users WHERE id=$1`, cmd.UserID).Scan(&wallet))
	require.NoError(t, integrationDB.QueryRowContext(ctx, `SELECT quota_used,usage_5h,usage_1d,usage_7d FROM api_keys WHERE id=$1`, cmd.APIKeyID).Scan(&keyQuota, &key5h, &key1d, &key7d))
	require.NoError(t, integrationDB.QueryRowContext(ctx, `SELECT COALESCE((extra->>'quota_used')::float8,0), COALESCE((extra->>'quota_daily_used')::float8,0), COALESCE((extra->>'quota_weekly_used')::float8,0) FROM accounts WHERE id=$1`, cmd.AccountID).Scan(&account, &daily, &weekly))
	m := float64(n)
	require.Equal(t, n, logs)
	require.Equal(t, n, ledger)
	require.InDelta(t, m*e.Log.ActualCost, cost, 1e-8)
	require.InDelta(t, 10-m*cmd.BalanceCost, wallet, 1e-8)
	require.InDelta(t, m*cmd.APIKeyQuotaCost, keyQuota, 1e-8)
	for _, got := range []float64{key5h, key1d, key7d} {
		require.InDelta(t, m*cmd.APIKeyRateLimitCost, got, 1e-8)
	}
	for _, got := range []float64{account, daily, weekly} {
		require.InDelta(t, m*cmd.AccountQuotaCost, got, 1e-8)
	}
	if cmd.SubscriptionID != nil {
		var day, week, month float64
		require.NoError(t, integrationDB.QueryRowContext(ctx, `SELECT daily_usage_usd, weekly_usage_usd, monthly_usage_usd FROM user_subscriptions WHERE id=$1`, *cmd.SubscriptionID).Scan(&day, &week, &month))
		for _, got := range []float64{day, week, month} {
			require.InDelta(t, m*cmd.SubscriptionCost, got, 1e-8)
		}
	}
}

func durablePlatformInsert(t *testing.T, event service.OpenAISettlementEvent) {
	t.Helper()
	_, err := integrationDB.ExecContext(t.Context(), `INSERT INTO user_platform_quotas (user_id,platform,daily_limit_usd,weekly_limit_usd,monthly_limit_usd,created_at,updated_at) VALUES ($1,$2,100,100,100,$3,$3)`, event.Command.UserID, event.Platform, event.Log.CreatedAt.Add(-time.Hour))
	require.NoError(t, err)
}

func TestOpenAIDurableSettlementTransactionAndRecovery(t *testing.T) {
	ctx := t.Context()
	repo := &usageBillingRepository{db: integrationDB}
	for _, sub := range []bool{false, true} {
		t.Run(fmt.Sprintf("subscription_%t", sub), func(t *testing.T) {
			e := durableEventFixture(t, sub)
			if !sub {
				durablePlatformInsert(t, e)
			}
			id := e.Command.RequestID
			require.NoError(t, repo.StageOpenAISettlement(ctx, e))
			// An unacknowledged committed receipt can safely be staged again.
			require.NoError(t, repo.StageOpenAISettlement(ctx, e))
			changed := e
			changed.Log.InputTokens++
			require.ErrorIs(t, repo.StageOpenAISettlement(ctx, changed), service.ErrUsageBillingRequestConflict)
			assertDurableEventSQL(t, e, 0)

			blocker, err := integrationDB.BeginTx(ctx, nil)
			require.NoError(t, err)
			defer blocker.Rollback()
			if sub {
				_, err = blocker.ExecContext(ctx, `SELECT id FROM user_subscriptions WHERE id=$1 FOR UPDATE`, *e.Command.SubscriptionID)
			} else {
				_, err = blocker.ExecContext(ctx, `SELECT id FROM users WHERE id=$1 FOR UPDATE`, e.Command.UserID)
			}
			require.NoError(t, err)
			applyCtx, cancel := context.WithTimeout(ctx, 150*time.Millisecond)
			work, err := repo.ApplyOpenAISettlement(applyCtx, id)
			cancel()
			require.Error(t, err)
			require.Nil(t, work)
			assertDurableEventSQL(t, e, 0)
			var attempts int
			var applied bool
			require.NoError(t, integrationDB.QueryRowContext(ctx, `SELECT attempts, applied_at IS NOT NULL FROM openai_settlement_outbox WHERE event_id=$1`, id).Scan(&attempts, &applied))
			require.Positive(t, attempts)
			require.False(t, applied)
			require.NoError(t, blocker.Rollback())

			forceOpenAISettlementDue(t, id)
			// Multiple workers on the same event (including inline recovery) may
			// contend, but exactly one gets the financial transaction.
			var wg sync.WaitGroup
			results := make(chan *service.OpenAISettlementWork, 12)
			errs := make(chan error, cap(results))
			for i := 0; i < cap(results); i++ {
				wg.Go(func() {
					w, err := repo.ApplyOpenAISettlement(ctx, id)
					errs <- err
					results <- w
				})
			}
			wg.Wait()
			close(results)
			close(errs)
			for err := range errs {
				require.NoError(t, err)
			}
			appliedCount := 0
			for w := range results {
				if w != nil {
					require.NotNil(t, w.Result)
					require.True(t, w.Result.Applied)
					require.True(t, w.InvalidateKey)
					appliedCount++
				}
			}
			require.Equal(t, 1, appliedCount)
			assertDurableEventSQL(t, e, 1)
			if !sub {
				durableAssertPlatform(t, e, 0.25, 0.25, 0.25)
			}
			// Leave the post-COMMIT receipt untouched and recover with a new
			// repository. A real child-process exit is covered separately.
			forceOpenAISettlementDue(t, id)
			other := &usageBillingRepository{db: integrationDB}
			work, err = other.ApplyOpenAISettlement(ctx, "")
			require.NoError(t, err)
			require.NotNil(t, work)
			require.Equal(t, id, work.Event.Command.RequestID)
			require.Nil(t, work.Result)
			require.True(t, work.InvalidateKey)
			require.NoError(t, other.FinishOpenAISettlement(ctx, id))
			require.NoError(t, other.StageOpenAISettlement(ctx, e))
			work, err = other.ApplyOpenAISettlement(ctx, id)
			require.NoError(t, err)
			require.NotNil(t, work)
			require.Nil(t, work.Result, "dedup tombstone must outlive the receipt")
			require.NoError(t, other.FinishOpenAISettlement(ctx, id))
			assertDurableEventSQL(t, e, 1)
			if !sub {
				durableAssertPlatform(t, e, 0.25, 0.25, 0.25)
			}
		})
	}
}

func forceOpenAISettlementDue(t *testing.T, id string) {
	t.Helper()
	_, err := integrationDB.ExecContext(t.Context(), `UPDATE openai_settlement_outbox SET next_attempt_at=now() WHERE event_id=$1`, id)
	require.NoError(t, err)
}

func durableAssertPlatform(t *testing.T, event service.OpenAISettlementEvent, wantDay, wantWeek, wantMonth float64) {
	t.Helper()
	var day, week, month float64
	require.NoError(t, integrationDB.QueryRowContext(t.Context(), `SELECT daily_usage_usd,weekly_usage_usd,monthly_usage_usd FROM user_platform_quotas WHERE user_id=$1 AND platform=$2 AND deleted_at IS NULL`, event.Command.UserID, event.Platform).Scan(&day, &week, &month))
	require.InDelta(t, wantDay, day, 1e-8)
	require.InDelta(t, wantWeek, week, 1e-8)
	require.InDelta(t, wantMonth, month, 1e-8)
}

func TestOpenAIDurableSettlementDoesNotMoveQuotaWindowsBackward(t *testing.T) {
	ctx := t.Context()
	e := durableEventFixture(t, false)
	e.Log.CreatedAt = e.Log.CreatedAt.Add(-40 * 24 * time.Hour)
	durablePlatformInsert(t, e)
	now := time.Now().UTC()
	_, err := integrationDB.ExecContext(ctx, `UPDATE user_platform_quotas SET daily_usage_usd=1,weekly_usage_usd=2,monthly_usage_usd=3,daily_window_start=$2,weekly_window_start=$3,monthly_window_start=$4 WHERE user_id=$1`, e.Command.UserID, timezone.StartOfDay(now), timezone.StartOfWeek(now), now.Add(-time.Hour))
	require.NoError(t, err)
	repo := &usageBillingRepository{db: integrationDB}
	require.NoError(t, repo.StageOpenAISettlement(ctx, e))
	work, err := repo.ApplyOpenAISettlement(ctx, e.Command.RequestID)
	require.NoError(t, err)
	require.NotNil(t, work)
	require.NotNil(t, work.Result)
	require.NoError(t, repo.FinishOpenAISettlement(ctx, e.Command.RequestID))
	assertDurableEventSQL(t, e, 1)
	durableAssertPlatform(t, e, 1, 2, 3)
}
