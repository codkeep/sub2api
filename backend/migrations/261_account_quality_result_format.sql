-- Keep display and judgment settings with the enqueued run, not the editable template.
ALTER TABLE account_quality_templates ADD COLUMN result_format jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE account_quality_batches ADD COLUMN result_format jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE account_quality_jobs
    ADD COLUMN preview_kind text NOT NULL DEFAULT '' CHECK (preview_kind IN ('','svg','image','text')),
    ADD COLUMN preview_image text NOT NULL DEFAULT '',
    ADD COLUMN preview_thumb text NOT NULL DEFAULT '',
    ADD COLUMN text_preview text NOT NULL DEFAULT '',
    ADD COLUMN verdict jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE INDEX account_quality_latest_output ON account_quality_jobs(task_id,finished_at DESC,id DESC)
    WHERE (has_svg OR preview_kind<>'') AND finished_at IS NOT NULL;
DROP INDEX account_quality_latest_svg;
