-- An allocation whose tunnel or DNS record Cloudflare failed to delete stays in `deleting`, and the
-- scheduled sweep tries again, backing off after each failure (`teardown_attempts`), at most once
-- `teardown_retry_at` has passed. `teardown_key` is the removed link's pinned key, so the machine's
-- repeated signed unlink is recognised while the teardown is pending. Rows already stuck in
-- `deleting` have neither, and are due at once.
ALTER TABLE allocations ADD COLUMN teardown_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE allocations ADD COLUMN teardown_retry_at INTEGER;
ALTER TABLE allocations ADD COLUMN teardown_key TEXT;
CREATE INDEX allocations_teardown ON allocations (state, teardown_retry_at);
