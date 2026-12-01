package service

import (
	app "github.com/Wei-Shaw/sub2api/internal/pkg/errors"
)

// Synthetic accounts have no real provider credentials.
const qualityScope = `a.deleted_at IS NULL AND (a.extra->'synthetic_ui_test') IS DISTINCT FROM 'true'::jsonb`

// Only migrated v0.2.40 sweeps follow the account pool. Never widen an existing schedule implicitly.
const qualityLegacyScope = qualityScope + ` AND a.platform='openai' AND a.type IN ('oauth','setup-token')`

// A shadow uses its own scheduling flags, but may only borrow live parent credentials.
const qualityEligible = `(a.status='active' AND a.schedulable
 AND (NOT a.auto_pause_on_expired OR a.expires_at IS NULL OR a.expires_at>now())
 AND (a.overload_until IS NULL OR a.overload_until<=now())
 AND (a.rate_limit_reset_at IS NULL OR a.rate_limit_reset_at<=now())
 AND (a.temp_unschedulable_until IS NULL OR a.temp_unschedulable_until<=now())
 AND (a.parent_account_id IS NULL OR EXISTS (
   SELECT 1 FROM accounts p WHERE p.id=a.parent_account_id AND p.deleted_at IS NULL AND p.platform='openai'
    AND p.type='oauth' AND p.parent_account_id IS NULL AND p.status='active'
    AND (p.extra->'synthetic_ui_test') IS DISTINCT FROM 'true'::jsonb
    AND (NOT p.auto_pause_on_expired OR p.expires_at IS NULL OR p.expires_at>now())
    AND (p.temp_unschedulable_until IS NULL OR p.temp_unschedulable_until<=now()))))`
const qualityFinished = `status IN ('completed','failed','skipped')`
const qualityCodePlaceholder = "（每次随机生成8位英文大写字母）"

func qualityBad(msg string) error      { return app.BadRequest("QUALITY_INVALID", msg) }
func qualityConflict(msg string) error { return app.Conflict("QUALITY_CONFLICT", msg) }
func qualityMissing() error {
	return app.NotFound("QUALITY_NOT_FOUND", "未找到对应的账户或监测记录")
}
