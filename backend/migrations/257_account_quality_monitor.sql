-- Apply the demotion independently of the administrator's base priority.
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS quality_demoted_until timestamptz;

CREATE TABLE IF NOT EXISTS account_quality_settings (
    id smallint PRIMARY KEY CHECK (id = 1),
    revision bigint NOT NULL DEFAULT 1,
    enabled boolean NOT NULL DEFAULT false,
    daily_at text NOT NULL DEFAULT '03:00',
    zone text NOT NULL DEFAULT 'Asia/Hong_Kong',
    model text NOT NULL DEFAULT 'gpt-5.4',
    active_template text NOT NULL DEFAULT 'pelican',
    templates jsonb NOT NULL,
    keep_count integer NOT NULL DEFAULT 10 CHECK (keep_count BETWEEN 1 AND 100),
    next_at timestamptz
);
INSERT INTO account_quality_settings (id, templates)
VALUES (1, jsonb_build_array(jsonb_build_object(
    'id', 'pelican', 'name', '鹈鹕骑自行车',
    'prompt', '生成一张鹈鹕骑自行车的 SVG 图，使用 viewBox="0 0 800 600"。在右下角以可见文字显示校验码（每次随机生成8位英文大写字母）。'
))) ON CONFLICT (id) DO NOTHING;

-- One immutable prompt/model snapshot per sweep, not per account.
CREATE TABLE IF NOT EXISTS account_quality_batches (
    id bigserial PRIMARY KEY,
    name text NOT NULL,
    prompt text NOT NULL,
    model text NOT NULL,
    source text NOT NULL CHECK (source IN ('manual', 'scheduled'))
);
CREATE TABLE IF NOT EXISTS account_quality_jobs (
    id bigserial PRIMARY KEY,
    batch_id bigint NOT NULL REFERENCES account_quality_batches(id),
    account_id bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'completed', 'failed', 'skipped')),
    queued_at timestamptz NOT NULL DEFAULT now(),
    started_at timestamptz,
    finished_at timestamptz,
    slot smallint CHECK (slot BETWEEN 1 AND 2),
    code text NOT NULL DEFAULT '',
    output text NOT NULL DEFAULT '',
    note text NOT NULL DEFAULT '',
    CHECK ((status = 'running') = (slot IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS account_quality_active_account ON account_quality_jobs(account_id) WHERE status IN ('queued', 'running');
CREATE UNIQUE INDEX IF NOT EXISTS account_quality_active_slot ON account_quality_jobs(slot) WHERE slot IS NOT NULL;
CREATE INDEX IF NOT EXISTS account_quality_queue ON account_quality_jobs(id) WHERE status = 'queued';
CREATE INDEX IF NOT EXISTS account_quality_history ON account_quality_jobs(account_id, id DESC);
CREATE INDEX IF NOT EXISTS account_quality_batch_refs ON account_quality_jobs(batch_id);
