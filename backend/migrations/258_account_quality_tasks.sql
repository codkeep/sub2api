CREATE TABLE account_quality_templates (
    id text PRIMARY KEY,
    revision bigint NOT NULL DEFAULT 1,
    name text NOT NULL,
    prompt text NOT NULL
);
INSERT INTO account_quality_templates (id, name, prompt)
SELECT t->>'id', t->>'name', t->>'prompt'
FROM account_quality_settings s CROSS JOIN LATERAL jsonb_array_elements(s.templates) AS items(t);

CREATE TABLE account_quality_tasks (
    id bigserial PRIMARY KEY,
    revision bigint NOT NULL DEFAULT 1,
    name text NOT NULL,
    template_id text NOT NULL REFERENCES account_quality_templates(id),
    model text NOT NULL,
    reasoning_effort text NOT NULL DEFAULT '',
    enabled boolean NOT NULL,
    period text NOT NULL CHECK (period IN ('daily','hourly','minutely')),
    interval_count integer NOT NULL CHECK ((period='daily' AND interval_count=1) OR (period='hourly' AND interval_count BETWEEN 1 AND 24) OR (period='minutely' AND interval_count BETWEEN 1 AND 60)),
    daily_at text NOT NULL,
    zone text NOT NULL,
    keep_count integer NOT NULL CHECK (keep_count BETWEEN 1 AND 100),
    next_at timestamptz,
    follow_eligible boolean NOT NULL DEFAULT false
);
CREATE INDEX account_quality_due_tasks ON account_quality_tasks(next_at, id) WHERE enabled;

-- Retain the configured legacy sweep and the history it already collected.
INSERT INTO account_quality_tasks (name, template_id, model, enabled, period, interval_count, daily_at, zone, keep_count, next_at, follow_eligible)
SELECT '原有账户质量监控', active_template, model, enabled, 'daily', 1, daily_at, zone, keep_count,
       CASE WHEN enabled THEN coalesce(next_at, now()) END, true
FROM account_quality_settings
WHERE enabled OR revision > 1 OR EXISTS (SELECT 1 FROM account_quality_jobs);
UPDATE account_quality_settings SET enabled=false, next_at=NULL WHERE id=1;

CREATE TABLE account_quality_task_accounts (
    task_id bigint NOT NULL REFERENCES account_quality_tasks(id) ON DELETE CASCADE,
    account_id bigint NOT NULL,
    account_name text NOT NULL,
    PRIMARY KEY (task_id, account_id)
);

DELETE FROM account_quality_batches b WHERE NOT EXISTS (SELECT 1 FROM account_quality_jobs j WHERE j.batch_id=b.id);
ALTER TABLE account_quality_batches
    ADD COLUMN task_id bigint REFERENCES account_quality_tasks(id) ON DELETE CASCADE,
    ADD COLUMN reasoning_effort text NOT NULL DEFAULT '',
    ADD COLUMN legacy_prompt boolean NOT NULL DEFAULT true,
    ADD COLUMN queued_at timestamptz NOT NULL DEFAULT now(),
    ADD COLUMN started_at timestamptz,
    ADD COLUMN finished_at timestamptz,
    ADD COLUMN total_count integer NOT NULL DEFAULT 0,
    ADD COLUMN done_count integer NOT NULL DEFAULT 0,
    ADD COLUMN completed_count integer NOT NULL DEFAULT 0,
    ADD COLUMN failed_count integer NOT NULL DEFAULT 0;
UPDATE account_quality_batches b SET task_id=(SELECT id FROM account_quality_tasks WHERE follow_eligible),
    queued_at=r.queued_at, started_at=r.started_at, finished_at=r.finished_at,
    total_count=r.total_count, done_count=r.done_count, completed_count=r.completed_count, failed_count=r.failed_count
FROM (
    SELECT batch_id, min(queued_at) AS queued_at, min(started_at) AS started_at,
           CASE WHEN count(*) FILTER (WHERE status IN ('queued','running'))=0 THEN coalesce(max(finished_at),max(queued_at)) END AS finished_at,
           count(*) AS total_count, count(*) FILTER (WHERE status IN ('completed','failed','skipped')) AS done_count,
           count(*) FILTER (WHERE status='completed') AS completed_count, count(*) FILTER (WHERE status='failed') AS failed_count
    FROM account_quality_jobs GROUP BY batch_id
) r WHERE r.batch_id=b.id;
ALTER TABLE account_quality_batches ALTER COLUMN task_id SET NOT NULL, ALTER COLUMN legacy_prompt SET DEFAULT false;
CREATE UNIQUE INDEX account_quality_batch_task_identity ON account_quality_batches(task_id,id DESC);
CREATE INDEX account_quality_unfinished_batches ON account_quality_batches(task_id) WHERE finished_at IS NULL;
CREATE INDEX account_quality_empty_batches ON account_quality_batches(task_id,id DESC) WHERE total_count=0;

ALTER TABLE account_quality_jobs
    ADD COLUMN task_id bigint,
    ADD COLUMN account_name text NOT NULL DEFAULT '',
    DROP CONSTRAINT account_quality_jobs_account_id_fkey,
    DROP CONSTRAINT account_quality_jobs_batch_id_fkey;
UPDATE account_quality_jobs j SET task_id=b.task_id, account_name=a.name
FROM account_quality_batches b, accounts a WHERE b.id=j.batch_id AND a.id=j.account_id;
ALTER TABLE account_quality_jobs ALTER COLUMN task_id SET NOT NULL,
    ADD FOREIGN KEY (task_id,batch_id) REFERENCES account_quality_batches(task_id,id) ON DELETE CASCADE;
DROP INDEX account_quality_active_account;
DROP INDEX account_quality_history;
CREATE UNIQUE INDEX account_quality_running_account ON account_quality_jobs(account_id) WHERE status='running';
CREATE INDEX account_quality_task_history ON account_quality_jobs(task_id,account_id,id DESC);
DROP INDEX account_quality_batch_refs;
CREATE INDEX account_quality_batch_results ON account_quality_jobs(batch_id,id DESC);
