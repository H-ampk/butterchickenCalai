-- ローカル検証用。受信箱は設定側で割り当てた内部 ID。
CREATE TABLE gmail_poll_state (
  mailbox_id TEXT PRIMARY KEY NOT NULL CHECK (
    length(mailbox_id) BETWEEN 1 AND 128 AND mailbox_id NOT GLOB '*[^A-Za-z0-9_-]*'),
  pending TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(pending) AND json_type(pending) = 'array' AND json_array_length(pending) <= 20),
  next_page_token TEXT CHECK (length(next_page_token) BETWEEN 1 AND 2048 AND next_page_token NOT GLOB '*[^!-~]*'),
  recent TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(recent) AND json_type(recent) = 'array' AND json_array_length(recent) <= 32),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()) CHECK (updated_at >= 0),
  claim_token TEXT CHECK (length(claim_token) > 0),
  lease_until INTEGER CHECK (lease_until >= 0),
  failures INTEGER NOT NULL DEFAULT 0 CHECK (failures BETWEEN 0 AND 5),
  next_run_at INTEGER NOT NULL DEFAULT 0 CHECK (next_run_at >= 0),
  stopped INTEGER NOT NULL DEFAULT 0 CHECK (stopped IN (0, 1)),
  CHECK ((claim_token IS NULL) = (lease_until IS NULL))
) STRICT;

CREATE TABLE intake_jobs (
  id TEXT PRIMARY KEY NOT NULL CHECK (length(id) > 0),
  source TEXT NOT NULL CHECK (source = 'gmail'),
  mailbox_id TEXT NOT NULL REFERENCES gmail_poll_state(mailbox_id) ON DELETE RESTRICT,
  message_id TEXT NOT NULL CHECK (
    length(message_id) BETWEEN 1 AND 128 AND message_id NOT GLOB '*[^A-Za-z0-9_-]*'),
  received_at INTEGER NOT NULL DEFAULT (unixepoch()) CHECK (received_at >= 0),
  state TEXT NOT NULL CHECK (state IN ('received', 'running', 'failed', 'rejected')),
  processed_at INTEGER CHECK (processed_at >= received_at),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  retryable INTEGER NOT NULL DEFAULT 0 CHECK (retryable IN (0, 1)),
  claim_token TEXT CHECK (length(claim_token) > 0),
  lease_until INTEGER CHECK (lease_until >= 0),
  error_code TEXT CHECK (error_code IN ('mime','body_size','decode','response_size','not_found','subject','temporary','access')),
  UNIQUE (mailbox_id, message_id),
  CHECK ((state = 'running') = (claim_token IS NOT NULL)),
  CHECK ((claim_token IS NULL) = (lease_until IS NULL)),
  CHECK ((state IN ('failed','rejected')) = (error_code IS NOT NULL)),
  CHECK ((state IN ('failed','rejected')) = (processed_at IS NOT NULL)),
  CHECK (retryable = 0 OR state = 'failed')
) STRICT;

CREATE INDEX idx_intake_jobs_state_lease ON intake_jobs(state, lease_until);
