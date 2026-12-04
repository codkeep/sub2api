ALTER TABLE account_quality_tasks ADD COLUMN api_key_id bigint, ADD COLUMN api_group_id bigint;
ALTER TABLE account_quality_batches ADD COLUMN api_key_id bigint, ADD COLUMN api_group_id bigint;

-- Keep templates, selections and history. A legacy task must explicitly bind a key before running again.
UPDATE account_quality_tasks SET enabled=false, next_at=NULL, revision=revision+1;

ALTER TABLE account_quality_jobs
    ADD COLUMN attempt_count integer NOT NULL DEFAULT 0,
    ADD COLUMN ready_at timestamptz NOT NULL DEFAULT '-infinity',
    ADD COLUMN elapsed_ms bigint NOT NULL DEFAULT 0,
    ADD COLUMN request_id text NOT NULL DEFAULT '',
    ADD COLUMN upstream_model text NOT NULL DEFAULT '',
    ADD COLUMN upstream_effort text NOT NULL DEFAULT '';
DROP INDEX IF EXISTS account_quality_queue;
CREATE INDEX account_quality_ready_jobs ON account_quality_jobs(ready_at,id) WHERE status='queued';

CREATE TABLE account_quality_retry_settings (
    id smallint PRIMARY KEY CHECK (id = 1),
    revision bigint NOT NULL DEFAULT 1,
    enabled boolean NOT NULL DEFAULT false,
    retries integer NOT NULL DEFAULT 2 CHECK (retries BETWEEN 1 AND 5),
    keywords jsonb NOT NULL CHECK (jsonb_typeof(keywords)='array' AND jsonb_array_length(keywords)<=50)
);
INSERT INTO account_quality_retry_settings(id,keywords) VALUES (1,'["Gateway Timeout"]');
