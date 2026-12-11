package repository

import (
	"context"
	"database/sql"
	"time"

	"github.com/Wei-Shaw/sub2api/internal/pkg/timezone"
	"github.com/Wei-Shaw/sub2api/internal/service"
)

func applyOpenAISettlementPlatformQuota(ctx context.Context, tx *sql.Tx, cmd *service.UsageBillingCommand, platform string, at time.Time) error {
	// Do not open a historical window, move an active start backwards or
	// charge an old event to a newly created limit. Day/week follow eligibility's
	// business timezone; monthly follows its rolling 30 days.
	now := time.Now()
	day, week := timezone.StartOfDay(at), timezone.StartOfWeek(at)
	_, err := tx.ExecContext(ctx, `
		WITH candidate AS (
			SELECT id,
				($7::boolean AND (daily_window_start IS NULL OR daily_window_start <= ($5::timestamptz))) AS bill_day,
				($8::boolean AND (weekly_window_start IS NULL OR weekly_window_start <= ($6::timestamptz))) AS bill_week,
				(($4::timestamptz) >= ($9::timestamptz) AND (monthly_window_start IS NULL OR monthly_window_start <= ($4::timestamptz))) AS bill_month
			FROM user_platform_quotas
			WHERE user_id=$1 AND platform=$2 AND deleted_at IS NULL AND created_at <= ($4::timestamptz)
				AND (daily_limit_usd IS NOT NULL OR weekly_limit_usd IS NOT NULL OR monthly_limit_usd IS NOT NULL)
			FOR UPDATE
		)
		UPDATE user_platform_quotas q SET
			daily_usage_usd = CASE WHEN NOT c.bill_day THEN q.daily_usage_usd WHEN q.daily_window_start=($5::timestamptz) THEN q.daily_usage_usd+$3 ELSE $3 END,
			weekly_usage_usd = CASE WHEN NOT c.bill_week THEN q.weekly_usage_usd WHEN q.weekly_window_start=($6::timestamptz) THEN q.weekly_usage_usd+$3 ELSE $3 END,
			monthly_usage_usd = CASE WHEN NOT c.bill_month THEN q.monthly_usage_usd
				WHEN q.monthly_window_start >= ($9::timestamptz) THEN q.monthly_usage_usd+$3 ELSE $3 END,
			daily_window_start = CASE WHEN c.bill_day THEN ($5::timestamptz) ELSE q.daily_window_start END,
			weekly_window_start = CASE WHEN c.bill_week THEN ($6::timestamptz) ELSE q.weekly_window_start END,
			monthly_window_start = CASE WHEN c.bill_month AND (q.monthly_window_start IS NULL OR q.monthly_window_start < ($9::timestamptz))
				THEN ($4::timestamptz) ELSE q.monthly_window_start END,
			updated_at = now()
		FROM candidate c WHERE q.id=c.id AND (c.bill_day OR c.bill_week OR c.bill_month)
	`, cmd.UserID, platform, cmd.BalanceCost, at, day, week,
		day.Equal(timezone.StartOfDay(now)), week.Equal(timezone.StartOfWeek(now)), now.Add(-30*24*time.Hour))
	return err
}
