-- A link removed at the relay without its machine, by an admin or because Clerk deleted its owner.
-- It keeps the machine's pinned key, so a request that machine signs can be told the link is gone
-- (410 link_removed) and nobody else learns it existed. Rows expire after 90 days, so a machine
-- that's off that long still finds out; a new link for the same owner and environment deletes the
-- row sooner.
CREATE TABLE removed_links (
  owner_id TEXT NOT NULL,
  environment_id TEXT NOT NULL,
  environment_public_key TEXT NOT NULL,
  unlinked_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (owner_id, environment_id)
);
CREATE INDEX removed_links_environment ON removed_links (environment_id);
CREATE INDEX removed_links_expiry ON removed_links (expires_at);
