-- Keep existing effective downgrades as legacy/manual: old releases did not
-- record reliable ownership, so attempting to infer it could restore the wrong account.
ALTER TABLE accounts ADD COLUMN quality_manual_demoted_until timestamptz;
UPDATE accounts SET quality_manual_demoted_until=quality_demoted_until
WHERE deleted_at IS NULL AND quality_demoted_until>now();

CREATE TABLE account_quality_task_demotions (
    task_id bigint NOT NULL REFERENCES account_quality_tasks(id) ON DELETE CASCADE,
    account_id bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    demoted_until timestamptz NOT NULL,
    PRIMARY KEY (task_id,account_id)
);
CREATE INDEX account_quality_demotion_account ON account_quality_task_demotions(account_id,demoted_until DESC);
CREATE INDEX account_quality_demotion_expiry ON account_quality_task_demotions(demoted_until);

-- Selections are live configuration. Do not delete job snapshots or valid
-- selections on unbound legacy tasks; those are inspected on re-binding.
WITH pruned AS (
    DELETE FROM account_quality_task_accounts m USING account_quality_tasks t
    WHERE t.id=m.task_id AND (
        NOT EXISTS (SELECT 1 FROM accounts a WHERE a.id=m.account_id AND a.deleted_at IS NULL)
        OR (t.api_group_id IS NOT NULL AND NOT EXISTS (
            SELECT 1 FROM account_groups ag WHERE ag.account_id=m.account_id AND ag.group_id=t.api_group_id
        ))
    ) RETURNING m.task_id
)
UPDATE account_quality_tasks SET revision=revision+1 WHERE id IN (SELECT task_id FROM pruned);

ALTER TABLE account_quality_jobs
    ADD COLUMN attempt_history jsonb NOT NULL DEFAULT '[]',
    ADD COLUMN retry_stop_note text NOT NULL DEFAULT '';

-- Old queued retries may have been persisted after an unknown delivery.
-- Keep the last recorded error and request ID, but do not send these again.
WITH stopped AS (
    UPDATE account_quality_jobs SET status='failed', finished_at=now(),
        retry_stop_note='升级前排队的重试无法确认原请求结果；未重新发送'
    WHERE status='queued' AND attempt_count>0
    RETURNING batch_id
), counts AS (
    SELECT batch_id,count(*)::int AS n FROM stopped GROUP BY batch_id
)
UPDATE account_quality_batches b SET done_count=least(b.total_count,b.done_count+c.n),
    failed_count=b.failed_count+c.n
FROM counts c WHERE b.id=c.batch_id;

-- Do not reopen or rebuild historical counters from a retention-trimmed job set.
UPDATE account_quality_batches b SET finished_at=now(),done_count=b.total_count
WHERE b.finished_at IS NULL AND NOT EXISTS (
    SELECT 1 FROM account_quality_jobs j WHERE j.batch_id=b.id AND j.status IN ('queued','running')
);

-- Change only the untouched, disabled default. Preserve administrators' rules.
UPDATE account_quality_retry_settings SET keywords='["Too Many Requests"]',revision=revision+1
WHERE id=1 AND revision=1 AND NOT enabled AND keywords='["Gateway Timeout"]'::jsonb;
