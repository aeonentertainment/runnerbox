-- An environment's subscription to GitHub App events: runner events for an installation, or pull
-- request events for a repository, by GitHub's numeric ID. Nothing from an event is ever kept.
-- Rows expire after a day unless the environment renews them, and unlinking deletes them.
CREATE TABLE github_subscriptions (
  environment_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('runners', 'pull_requests')),
  target INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (environment_id, user_id, kind, target)
);
CREATE INDEX github_subscriptions_target ON github_subscriptions (kind, target);

-- Calls counted per key in fixed windows, for rate limits. A key names its window, so rows are
-- swept once the window ends.
CREATE TABLE rate_counts (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
