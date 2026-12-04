CREATE TABLE account_quality_demotion_settings (
    id smallint PRIMARY KEY CHECK (id = 1),
    revision bigint NOT NULL DEFAULT 1,
    default_minutes integer NOT NULL DEFAULT 60 CHECK (default_minutes BETWEEN 1 AND 43200),
    auto_enabled boolean NOT NULL DEFAULT false,
    rules jsonb NOT NULL CHECK (jsonb_typeof(rules) = 'array' AND jsonb_array_length(rules) <= 50)
);
INSERT INTO account_quality_demotion_settings (id, rules) VALUES (1, jsonb_build_array(jsonb_build_object(
    'keyword', 'Our servers are currently overloaded. Please try again later.', 'minutes', NULL::integer
)));

ALTER TABLE account_quality_jobs
    ADD COLUMN has_svg boolean NOT NULL DEFAULT false,
    ADD COLUMN demotion_keyword text NOT NULL DEFAULT '',
    ADD COLUMN auto_demoted_until timestamptz;

-- Mark old previews once, without copying output or changing retained results.
UPDATE account_quality_jobs SET has_svg=true
WHERE finished_at IS NOT NULL AND output ~* $svg$<svg([[:space:]]([^<>"']|"[^"]*"|'[^']*')*)?(/>|>.*</svg[[:space:]]*>)$svg$;
CREATE INDEX account_quality_result_gallery ON account_quality_jobs(task_id,finished_at DESC,id DESC) WHERE finished_at IS NOT NULL;
CREATE INDEX account_quality_latest_svg ON account_quality_jobs(task_id,finished_at DESC,id DESC) WHERE has_svg AND finished_at IS NOT NULL;
