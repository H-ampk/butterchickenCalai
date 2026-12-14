-- ローカル検証用。既存の割引では価格・在庫の組を NULL のまま維持する。
ALTER TABLE discounts ADD COLUMN regular_price INTEGER;
ALTER TABLE discounts ADD COLUMN discount_price INTEGER;
ALTER TABLE discounts ADD COLUMN stock INTEGER CHECK (
  (regular_price IS NULL AND discount_price IS NULL AND stock IS NULL)
  OR (typeof(regular_price) = 'integer' AND regular_price BETWEEN 0 AND 9007199254740991
    AND typeof(discount_price) = 'integer' AND discount_price BETWEEN 0 AND regular_price
    AND typeof(stock) = 'integer' AND stock BETWEEN 0 AND 9007199254740991)
);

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
  error_code TEXT CHECK (error_code IN ('mime','body_size','decode','response_size','not_found','subject','temporary','access','invalid','duplicate','publication','product','decimal','overnight','attempt_limit')),
  shop_id TEXT UNIQUE REFERENCES shops(id) DEFERRABLE INITIALLY DEFERRED,
  discount_id TEXT UNIQUE REFERENCES discounts(id) DEFERRABLE INITIALLY DEFERRED,
  product_only INTEGER NOT NULL DEFAULT 0 CHECK (product_only IN (0,1)),
  CHECK ((state = 'succeeded') = ((shop_id IS NOT NULL) + (discount_id IS NOT NULL))),
  CHECK (product_only = 0 OR shop_id IS NULL),
  UNIQUE (mailbox_id, message_id),
  CHECK ((state = 'running') = (claim_token IS NOT NULL)),
  CHECK ((claim_token IS NULL) = (lease_until IS NULL)),
  CHECK ((state IN ('failed','rejected','held')) = (error_code IS NOT NULL)),
  CHECK ((state IN ('failed','rejected','held','succeeded')) = (processed_at IS NOT NULL)),
  CHECK (retryable = 0 OR state = 'failed')
) STRICT;

INSERT INTO intake_jobs_next
  SELECT id, source, mailbox_id, message_id, received_at, state, processed_at,
         attempts, retryable, claim_token, lease_until, error_code, shop_id, NULL,
         CASE WHEN state = 'held' AND error_code = 'product' THEN 1 ELSE 0 END
  FROM intake_jobs;
DROP TABLE intake_jobs;
ALTER TABLE intake_jobs_next RENAME TO intake_jobs;

CREATE INDEX idx_intake_jobs_state_lease ON intake_jobs(state, lease_until);
