-- Capture preflight diagnostics only for newly skipped jobs. Old records do not
-- have a trustworthy status snapshot, so preserve their notes without backfill.
ALTER TABLE account_quality_jobs ADD COLUMN IF NOT EXISTS skip_context jsonb;
