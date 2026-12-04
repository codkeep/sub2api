-- Keep active claims, their uniqueness guarantees, and the existing queue.
ALTER TABLE account_quality_jobs
    DROP CONSTRAINT account_quality_jobs_slot_check,
    ADD CONSTRAINT account_quality_jobs_slot_check CHECK (slot BETWEEN 1 AND 32);

CREATE INDEX account_quality_batch_ready_jobs ON account_quality_jobs(batch_id,ready_at,id) WHERE status='queued';

CREATE TABLE account_quality_dispatch_settings (
    id smallint PRIMARY KEY CHECK (id=1),
    revision bigint NOT NULL DEFAULT 1,
    total_concurrency integer NOT NULL DEFAULT 8 CHECK (total_concurrency BETWEEN 1 AND 32),
    task_concurrency integer NOT NULL DEFAULT 4 CHECK (task_concurrency BETWEEN 1 AND total_concurrency)
);
INSERT INTO account_quality_dispatch_settings(id) VALUES (1);
