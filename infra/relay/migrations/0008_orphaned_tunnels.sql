-- A tunnel and DNS record that provisioning made after an unlink took its allocation, and failed to
-- delete at once. Nothing else refers to them, so the scheduled sweep retries the delete, with the
-- same backoff as a teardown (`attempts` failures so far, next try at `retry_at`, ms), until
-- Cloudflare has deleted both or answers 404.
CREATE TABLE orphaned_tunnels (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id TEXT NOT NULL,
  environment_id TEXT NOT NULL,
  hostname TEXT NOT NULL,
  tunnel_id TEXT,
  dns_record_id TEXT,
  attempts INTEGER NOT NULL,
  retry_at INTEGER NOT NULL
);
CREATE INDEX orphaned_tunnels_due ON orphaned_tunnels (retry_at);
