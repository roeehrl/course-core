-- Stored lesson narration for reading parts. Audio and word timings belong to one
-- published course digest and reading-part id. Learners hear a recording only after
-- staff review. Generation is a staff action charged to the workspace budget.
-- The speech credential stays in the provider vault (service key "speech"); this
-- migration stores no key.

CREATE TABLE lesson_speech_prices (
  workspace_id uuid PRIMARY KEY REFERENCES workspaces(id),
  micro_usd_per_million_characters bigint NOT NULL CHECK (micro_usd_per_million_characters BETWEEN 1 AND 1000000000),
  revision integer NOT NULL CHECK (revision > 0),
  changed_by uuid NOT NULL REFERENCES app_users(id),
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE lesson_speech_recordings (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  release_id uuid NOT NULL,
  course_digest text NOT NULL CHECK (course_digest ~ '^[a-f0-9]{64}$'),
  episode_id text NOT NULL CHECK (length(episode_id) BETWEEN 1 AND 128),
  block_id text NOT NULL CHECK (length(block_id) BETWEEN 1 AND 128),
  locale text NOT NULL CHECK (locale IN ('en', 'he')),
  spoken_script text NOT NULL CHECK (length(spoken_script) BETWEEN 1 AND 20000),
  display_tokens jsonb NOT NULL CHECK (jsonb_typeof(display_tokens) = 'array'),
  spoken_words jsonb NOT NULL CHECK (jsonb_typeof(spoken_words) = 'array'),
  mime_type text CHECK (mime_type IS NULL OR mime_type = 'audio/wav'),
  byte_length integer CHECK (byte_length IS NULL OR byte_length BETWEEN 44 AND 20000000),
  sha256 text CHECK (sha256 IS NULL OR sha256 ~ '^[a-f0-9]{64}$'),
  content bytea,
  state text NOT NULL CHECK (state IN ('generating', 'under_review', 'approved', 'rejected', 'failed', 'uncertain')),
  character_count integer NOT NULL CHECK (character_count BETWEEN 1 AND 20000),
  estimate_micro_usd bigint NOT NULL CHECK (estimate_micro_usd >= 0),
  reserved_micro_usd bigint NOT NULL CHECK (reserved_micro_usd >= 0),
  failure_code text CHECK (failure_code IS NULL OR failure_code ~ '^[A-Z][A-Z0-9_]{1,99}$'),
  created_by uuid NOT NULL REFERENCES app_users(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  reviewed_by uuid REFERENCES app_users(id),
  reviewed_at timestamptz,
  review_rationale text CHECK (review_rationale IS NULL OR length(review_rationale) BETWEEN 3 AND 2000),
  FOREIGN KEY (release_id, workspace_id) REFERENCES course_releases(id, workspace_id),
  CHECK (
    (state IN ('generating', 'failed', 'uncertain') AND content IS NULL AND byte_length IS NULL AND sha256 IS NULL AND mime_type IS NULL)
    OR (state IN ('under_review', 'approved', 'rejected') AND content IS NOT NULL AND byte_length IS NOT NULL AND sha256 IS NOT NULL AND mime_type = 'audio/wav' AND octet_length(content) = byte_length)
  ),
  CHECK ((state IN ('approved', 'rejected')) = (reviewed_at IS NOT NULL)),
  CHECK (state NOT IN ('failed', 'uncertain') OR failure_code IS NOT NULL)
);
CREATE INDEX lesson_speech_recordings_part ON lesson_speech_recordings (release_id, episode_id, block_id, created_at DESC);
CREATE UNIQUE INDEX lesson_speech_recordings_approved ON lesson_speech_recordings (release_id, episode_id, block_id) WHERE state = 'approved';
-- At most one in-flight or unreviewed take per reading part.
CREATE UNIQUE INDEX lesson_speech_recordings_open ON lesson_speech_recordings (release_id, episode_id, block_id) WHERE state IN ('generating', 'under_review', 'uncertain');

CREATE TABLE lesson_speech_commands (
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 8 AND 200),
  request_digest text NOT NULL CHECK (request_digest ~ '^[a-f0-9]{64}$'),
  actor_id uuid NOT NULL REFERENCES app_users(id),
  response jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (workspace_id, idempotency_key)
);

-- Speech generation is workspace-paid work with no enrollment, like a quality check.
ALTER TABLE provider_spend_ledger DROP CONSTRAINT provider_spend_ledger_source_check;
ALTER TABLE provider_spend_ledger ADD CONSTRAINT provider_spend_ledger_source_check
  CHECK (source IN ('supervisor', 'media', 'quality_check', 'speech'));
ALTER TABLE provider_spend_ledger DROP CONSTRAINT provider_spend_ledger_enrollment_scope;
ALTER TABLE provider_spend_ledger ADD CONSTRAINT provider_spend_ledger_enrollment_scope
  CHECK ((enrollment_id IS NULL) = (source IN ('quality_check', 'speech')));
ALTER TABLE provider_spend_ledger DROP CONSTRAINT provider_spend_ledger_role_check;
ALTER TABLE provider_spend_ledger ADD CONSTRAINT provider_spend_ledger_role_check
  CHECK (role IN ('supervisor', 'companion', 'research', 'media', 'reviewer', 'speech'));

-- Speech is priced per character, not by a model price version.
DO $$
DECLARE conname text;
BEGIN
  SELECT c.conname INTO conname
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
   WHERE t.relname = 'provider_spend_ledger' AND c.contype = 'c'
     AND pg_get_constraintdef(c.oid) LIKE '%pricing_version_id IS NOT NULL%';
  IF conname IS NOT NULL THEN
    EXECUTE format('ALTER TABLE provider_spend_ledger DROP CONSTRAINT %I', conname);
  END IF;
END $$;
ALTER TABLE provider_spend_ledger ADD CONSTRAINT provider_spend_ledger_reconciled_price
  CHECK (state <> 'reconciled' OR pricing_version_id IS NOT NULL OR source = 'speech');
