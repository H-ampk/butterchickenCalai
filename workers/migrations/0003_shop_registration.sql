-- #63 / #88 既存の受付を維持し、結果と保留状態を追加する。抵触時は移行を中止。
CREATE TABLE intake_jobs_next (
  id TEXT PRIMARY KEY NOT NULL CHECK (length(id) > 0),
  source TEXT NOT NULL CHECK (source = 'gmail'),
  mailbox_id TEXT NOT NULL REFERENCES gmail_poll_state(mailbox_id) ON DELETE RESTRICT,
  message_id TEXT NOT NULL CHECK (
    length(message_id) BETWEEN 1 AND 128 AND message_id NOT GLOB '*[^A-Za-z0-9_-]*'),
  received_at INTEGER NOT NULL DEFAULT (unixepoch()) CHECK (received_at >= 0),
  state TEXT NOT NULL CHECK (state IN ('received', 'running', 'held', 'succeeded', 'failed', 'rejected')),
  processed_at INTEGER CHECK (processed_at >= received_at),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  retryable INTEGER NOT NULL DEFAULT 0 CHECK (retryable IN (0, 1)),
  claim_token TEXT CHECK (length(claim_token) > 0),
  lease_until INTEGER CHECK (lease_until >= 0),
  error_code TEXT CHECK (error_code IN ('mime','body_size','decode','response_size','not_found','subject','temporary','access','invalid','duplicate','publication','product')),
  shop_id TEXT UNIQUE REFERENCES shops(id) DEFERRABLE INITIALLY DEFERRED,
  CHECK ((state = 'succeeded') = (shop_id IS NOT NULL)),
  UNIQUE (mailbox_id, message_id),
  CHECK ((state = 'running') = (claim_token IS NOT NULL)),
  CHECK ((claim_token IS NULL) = (lease_until IS NULL)),
  CHECK ((state IN ('failed','rejected','held')) = (error_code IS NOT NULL)),
  CHECK ((state IN ('failed','rejected','held','succeeded')) = (processed_at IS NOT NULL)),
  CHECK (retryable = 0 OR state = 'failed')
) STRICT;

INSERT INTO intake_jobs_next
  SELECT id, source, mailbox_id, message_id, received_at, state, processed_at,
         attempts, retryable, claim_token, lease_until, error_code, NULL
  FROM intake_jobs;
DROP TABLE intake_jobs;
ALTER TABLE intake_jobs_next RENAME TO intake_jobs;

CREATE INDEX idx_intake_jobs_state_lease ON intake_jobs(state, lease_until);
