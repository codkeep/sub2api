-- Match v0.2.44's default monitoring pressure against shared business accounts.
-- Keep explicit administrator saves and all existing queue/slot state.
ALTER TABLE account_quality_dispatch_settings
    ALTER COLUMN total_concurrency SET DEFAULT 2,
    ALTER COLUMN task_concurrency SET DEFAULT 2;

UPDATE account_quality_dispatch_settings
SET total_concurrency=2, task_concurrency=2, revision=revision+1
WHERE id=1 AND revision=1 AND total_concurrency=8 AND task_concurrency=4;
