-- Links belong to an owner: one person, as every link made before this, or an organization whose
-- members all reach it. Owner IDs are Clerk's, so a person's (`user_…`) and an organization's
-- (`org_…`) never collide, and rows are looked up by the owner's ID alone. Every existing row
-- becomes its person's own link, made by them, under the same keys: nobody relinks, and a tunnel's
-- hostname, the hash of owner and environment, stays what it was.
ALTER TABLE links RENAME COLUMN user_id TO owner_id;
ALTER TABLE links ADD COLUMN owner_kind TEXT NOT NULL DEFAULT 'user' CHECK (owner_kind IN ('user', 'org'));
-- The person who linked it. For a personal link, the owner. SQLite adds a NOT NULL column only with
-- a default; the update below replaces it on every existing row, and the store always writes it.
ALTER TABLE links ADD COLUMN linked_by TEXT NOT NULL DEFAULT '';
UPDATE links SET linked_by = owner_id;

ALTER TABLE allocations RENAME COLUMN user_id TO owner_id;
ALTER TABLE github_subscriptions RENAME COLUMN user_id TO owner_id;

-- Alerts go to the owner's destination and count against the owner's hourly limit.
ALTER TABLE slack_destinations RENAME COLUMN user_id TO owner_id;
ALTER TABLE alert_counts RENAME COLUMN user_id TO owner_id;
