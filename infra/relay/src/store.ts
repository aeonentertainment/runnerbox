// The subset of Cloudflare D1 the relay uses. A D1 binding satisfies it, and tests back it with
// node:sqlite, so the same SQL runs in both.
export interface D1Statement {
  bind(...values: unknown[]): D1Statement;
  first<T>(): Promise<T | null>;
  run(): Promise<{ meta: { changes: number } }>;
  all<T>(): Promise<{ results: T[] }>;
}
export interface D1Like {
  prepare(sql: string): D1Statement;
  // Runs the statements in one transaction: all of them or none.
  batch(statements: D1Statement[]): Promise<unknown>;
}

export type OwnerKind = "user" | "org";

export type Link = {
  owner_id: string;
  owner_kind: OwnerKind;
  // Who linked it; for a personal link, the owner.
  linked_by: string;
  environment_id: string;
  label: string;
  environment_public_key: string;
  http_base_url: string;
  linked_at: string;
};

// A link removed at the relay without its machine; see migrations/0006_removed_links.sql.
export type RemovedLink = { owner_id: string; environment_id: string; environment_public_key: string; unlinked_at: number };

// How long a removed link's machine can still be told so, for a machine that's off for weeks.
const REMOVED_LINK_MS = 90 * 24 * 60 * 60_000;
// An owner holds a few links at once, so 16 removals cover any real churn.
export const REMOVED_LINKS_PER_OWNER = 16;

export type Allocation = {
  owner_id: string;
  environment_id: string;
  hostname: string;
  http_base_url: string;
  tunnel_id: string | null;
  dns_record_id: string | null;
  origin_host: string;
  origin_port: number;
  state: "provisioning" | "ready" | "deleting";
  generation: number;
  updated_at: string;
  recovery_registered_at: string | null;
  tunnel_released_at: string | null;
  // A teardown Cloudflare failed; see migrations/0007_teardown_retries.sql.
  teardown_attempts: number;
  teardown_retry_at: number | null;
  teardown_key: string | null;
};

export type OrphanedTunnel = {
  id: number;
  owner_id: string;
  environment_id: string;
  hostname: string;
  tunnel_id: string | null;
  dns_record_id: string | null;
  attempts: number;
  retry_at: number;
};

// A teardown just claimed is left to the request that claimed it for this long before the sweep
// may retry it; after each failure the wait doubles, up to TEARDOWN_BACKOFF_MAX_MS.
const TEARDOWN_GRACE_MS = 5 * 60_000;
const TEARDOWN_BACKOFF_MAX_MS = 6 * 60 * 60_000;

// A link and its allocation are keyed by the owner's ID alone: Clerk's person and organization IDs
// can't collide.
type Key = { ownerId: string; environmentId: string };

export type SlackDestination = {
  owner_id: string;
  team_id: string;
  team_name: string;
  channel: string;
  webhook_encrypted: string;
  token_encrypted: string;
  connected_at: string;
};

export type GitHubSubscriptionKind = "runners" | "pull_requests";

// A linked environment subscribed to an event, at the address of its ready tunnel.
export type Subscriber = { owner_id: string; environment_id: string; http_base_url: string };

export function createStore(db: D1Like, now: () => number) {
  const iso = () => new Date(now()).toISOString();
  // Counts one more under `key` in the current window of `windowMs`, and returns the count.
  const count = async (key: string, windowMs: number) => {
    const window = Math.floor(now() / windowMs);
    await db.prepare("DELETE FROM rate_counts WHERE expires_at <= ?").bind(now()).run();
    const row = await db
      .prepare("INSERT INTO rate_counts (key, count, expires_at) VALUES (?, 1, ?) ON CONFLICT (key) DO UPDATE SET count = count + 1 RETURNING count")
      .bind(`${key}:${windowMs}:${window}`, (window + 1) * windowMs)
      .first<{ count: number }>();
    return row?.count ?? 0;
  };
  return {
    // True the first time a key is seen; false on a replay. Expired keys are swept on the way.
    async consumeOnce(key: string, expiresAt: number) {
      await db.prepare("DELETE FROM used_nonces WHERE expires_at < ?").bind(now()).run();
      const { meta } = await db.prepare("INSERT OR IGNORE INTO used_nonces (key, expires_at) VALUES (?, ?)").bind(key, expiresAt).run();
      return meta.changes === 1;
    },
    // Gives a key back, for work that failed before it did anything and will be retried.
    releaseOnce: (key: string) => db.prepare("DELETE FROM used_nonces WHERE key = ?").bind(key).run(),

    slackDestination: (ownerId: string) => db.prepare("SELECT * FROM slack_destinations WHERE owner_id = ?").bind(ownerId).first<SlackDestination>(),
    slackDestinationsForTeam: async (teamId: string) => (await db.prepare("SELECT * FROM slack_destinations WHERE team_id = ?").bind(teamId).all<SlackDestination>()).results,
    putSlackDestination: (row: SlackDestination) =>
      db
        .prepare("INSERT OR REPLACE INTO slack_destinations (owner_id, team_id, team_name, channel, webhook_encrypted, token_encrypted, connected_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .bind(row.owner_id, row.team_id, row.team_name, row.channel, row.webhook_encrypted, row.token_encrypted, row.connected_at)
        .run(),
    deleteSlackDestination: (ownerId: string) => db.prepare("DELETE FROM slack_destinations WHERE owner_id = ?").bind(ownerId).run(),
    // Counts one more alert this hour, and says whether it's within `limit`. Older hours go on the way.
    async countAlert(ownerId: string, limit: number) {
      const hour = Math.floor(now() / 3_600_000);
      await db.prepare("DELETE FROM alert_counts WHERE hour < ?").bind(hour).run();
      await db.prepare("INSERT INTO alert_counts (owner_id, hour, sent) VALUES (?, ?, 1) ON CONFLICT (owner_id, hour) DO UPDATE SET sent = sent + 1").bind(ownerId, hour).run();
      const row = await db.prepare("SELECT sent FROM alert_counts WHERE owner_id = ? AND hour = ?").bind(ownerId, hour).first<{ sent: number }>();
      return (row?.sent ?? 0) <= limit;
    },
    // Counts one more call under `key` in the current window of `windowMs`, and says whether it's
    // within `limit`. Ended windows go on the way. Windows are fixed, so a burst across a boundary
    // can get up to twice `limit` in a span of `windowMs`.
    countWithin: async (key: string, windowMs: number, limit: number) => (await count(key, windowMs)) <= limit,
    // Takes one of `limit` under `key` in the current window, in one statement so concurrent
    // requests can't pass it, and returns how to give it back; null, taking nothing, when none is
    // left. For a limit on work that may not happen: take before it, give back if it doesn't.
    async take(key: string, windowMs: number, limit: number) {
      const window = Math.floor(now() / windowMs);
      const rowKey = `${key}:${windowMs}:${window}`;
      await db.prepare("DELETE FROM rate_counts WHERE expires_at <= ?").bind(now()).run();
      const { meta } = await db
        .prepare(
          `INSERT INTO rate_counts (key, count, expires_at) SELECT ?1, 1, ?2 WHERE ?3 > 0
           ON CONFLICT (key) DO UPDATE SET count = count + 1 WHERE rate_counts.count < ?3`,
        )
        .bind(rowKey, (window + 1) * windowMs, limit)
        .run();
      if (meta.changes !== 1) return null;
      return async () => void (await db.prepare("UPDATE rate_counts SET count = count - 1 WHERE key = ? AND count > 0").bind(rowKey).run());
    },

    // Adds or renews a subscription, unless the environment already holds `max` others of this kind.
    // One statement, so concurrent calls can't pass the limit; renewing is never counted against itself.
    async subscribe(row: { ownerId: string; environmentId: string; kind: GitHubSubscriptionKind; target: number; expiresAt: number }, max: number) {
      await db.prepare("DELETE FROM github_subscriptions WHERE expires_at <= ?").bind(now()).run();
      const { meta } = await db
        .prepare(
          `INSERT INTO github_subscriptions (environment_id, owner_id, kind, target, subscribed_at, expires_at)
           SELECT ?1, ?2, ?3, ?4, ?7, ?5
           WHERE (SELECT COUNT(*) FROM github_subscriptions WHERE environment_id = ?1 AND kind = ?3 AND target <> ?4) < ?6
           ON CONFLICT (environment_id, owner_id, kind, target) DO UPDATE SET expires_at = excluded.expires_at`,
        )
        .bind(row.environmentId, row.ownerId, row.kind, row.target, row.expiresAt, max, now())
        .run();
      return meta.changes === 1;
    },
    // Every environment with a current subscription to this target that is still linked and has a
    // ready tunnel, at most `limit` of them, oldest subscription first: renewing can't jump the queue.
    subscribers: async (kind: GitHubSubscriptionKind, target: number, limit: number) =>
      (
        await db
          .prepare(
            `SELECT s.owner_id, s.environment_id, l.http_base_url FROM github_subscriptions s
             JOIN links l ON l.owner_id = s.owner_id AND l.environment_id = s.environment_id
             JOIN allocations a ON a.owner_id = s.owner_id AND a.environment_id = s.environment_id
             WHERE s.kind = ? AND s.target = ? AND s.expires_at > ?
               AND a.state = 'ready' AND a.tunnel_id IS NOT NULL AND a.http_base_url = l.http_base_url
             ORDER BY s.subscribed_at, s.environment_id LIMIT ?`,
          )
          .bind(kind, target, now(), limit)
          .all<Subscriber>()
      ).results,

    link: ({ ownerId, environmentId }: Key) =>
      db.prepare("SELECT * FROM links WHERE owner_id = ? AND environment_id = ?").bind(ownerId, environmentId).first<Link>(),
    // Every link of these owners, oldest first, in one query however many there are.
    linksForOwners: async (ownerIds: ReadonlyArray<string>) =>
      (await db.prepare("SELECT * FROM links WHERE owner_id IN (SELECT value FROM json_each(?)) ORDER BY linked_at").bind(JSON.stringify(ownerIds)).all<Link>()).results,
    linksForEnvironment: async (environmentId: string) =>
      (await db.prepare("SELECT * FROM links WHERE environment_id = ?").bind(environmentId).all<Link>()).results,
    // Creates the link, or updates one made with the same key, in one statement. A link under
    // another key, including one a concurrent request made a moment ago, is a key mismatch, so only
    // one key can ever win and the loser can stop before touching the allocation. Only a new link
    // is counted against `maxLinks`, and against `ceiling` links in all when given, in the same
    // statement, so concurrent requests can't pass either. A link that already exists is updated
    // whatever the counts, so an owner left over a lowered cap still relinks the machines they
    // hold, and it keeps who first linked it.
    claimLink: async (link: Omit<Link, "linked_at">, maxLinks: number, ceiling: number | null = null): Promise<"claimed" | "key_mismatch" | "limit_reached" | "ceiling_reached"> => {
      const { meta } = await db
        .prepare(
          `INSERT INTO links (owner_id, environment_id, label, environment_public_key, http_base_url, linked_at, owner_kind, linked_by)
           SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?8, ?9
           WHERE EXISTS (SELECT 1 FROM links WHERE owner_id = ?1 AND environment_id = ?2)
              OR ((SELECT COUNT(*) FROM links WHERE owner_id = ?1) < ?7 AND (?10 IS NULL OR (SELECT COUNT(*) FROM links) < ?10))
           ON CONFLICT (owner_id, environment_id) DO UPDATE SET label = excluded.label, http_base_url = excluded.http_base_url
           WHERE links.environment_public_key = excluded.environment_public_key`,
        )
        .bind(link.owner_id, link.environment_id, link.label, link.environment_public_key, link.http_base_url, iso(), maxLinks, link.owner_kind, link.linked_by, ceiling)
        .run();
      if (meta.changes === 1) {
        // A new link replaces any record of an earlier one removed for the same owner and machine.
        await db.prepare("DELETE FROM removed_links WHERE owner_id = ? AND environment_id = ?").bind(link.owner_id, link.environment_id).run();
        return "claimed";
      }
      // The statement decided; which count refused it is read after, in one query, when a
      // concurrent link or unlink may have moved either. The ceiling is named only while that read
      // shows the relay full and the owner under its cap, and the owner's cap otherwise.
      const refused = await db
        .prepare(
          "SELECT (SELECT environment_public_key FROM links WHERE owner_id = ?1 AND environment_id = ?2) AS key, (SELECT COUNT(*) FROM links WHERE owner_id = ?1) AS held, (SELECT COUNT(*) FROM links) AS total",
        )
        .bind(link.owner_id, link.environment_id)
        .first<{ key: string | null; held: number; total: number }>();
      if (refused?.key && refused.key !== link.environment_public_key) return "key_mismatch";
      const full = ceiling !== null && refused !== null && refused.held < maxLinks && refused.total >= ceiling;
      return full ? "ceiling_reached" : "limit_reached";
    },
    // Every link the relay holds, for every owner.
    countLinks: async () => (await db.prepare("SELECT COUNT(*) AS total FROM links").first<{ total: number }>())?.total ?? 0,
    // The operator's exact cap for this owner, or null; see migrations/0009_link_limits.sql.
    linkLimitOverride: async (ownerId: string) =>
      (await db.prepare("SELECT max_links FROM link_limits WHERE owner_id = ?").bind(ownerId).first<{ max_links: number }>())?.max_links ?? null,
    // The link and its event subscriptions together, so a failure can't leave subscriptions behind.
    deleteLink: ({ ownerId, environmentId }: Key) =>
      db.batch([
        db.prepare("DELETE FROM links WHERE owner_id = ? AND environment_id = ?").bind(ownerId, environmentId),
        db.prepare("DELETE FROM github_subscriptions WHERE owner_id = ? AND environment_id = ?").bind(ownerId, environmentId),
      ]),
    // Deletes a link its machine didn't ask to end, keeping its pinned key and the time, so the
    // machine can be told. Expired records go in the same step, and so does all but the owner's
    // newest REMOVED_LINKS_PER_OWNER, so linking and removing in a loop can't grow the table.
    deleteLinkWithoutMachine: (link: Link) =>
      db.batch([
        db.prepare("DELETE FROM removed_links WHERE expires_at <= ?").bind(now()),
        db
          .prepare("INSERT OR REPLACE INTO removed_links (owner_id, environment_id, environment_public_key, unlinked_at, expires_at) VALUES (?, ?, ?, ?, ?)")
          .bind(link.owner_id, link.environment_id, link.environment_public_key, now(), now() + REMOVED_LINK_MS),
        db
          .prepare("DELETE FROM removed_links WHERE owner_id = ?1 AND rowid NOT IN (SELECT rowid FROM removed_links WHERE owner_id = ?1 ORDER BY unlinked_at DESC, rowid DESC LIMIT ?2)")
          .bind(link.owner_id, REMOVED_LINKS_PER_OWNER),
        db.prepare("DELETE FROM links WHERE owner_id = ? AND environment_id = ?").bind(link.owner_id, link.environment_id),
        db.prepare("DELETE FROM github_subscriptions WHERE owner_id = ? AND environment_id = ?").bind(link.owner_id, link.environment_id),
      ]),
    // Removed links of this environment that haven't expired: one owner's, or every owner's.
    removedLinks: async (environmentId: string, ownerId?: string) =>
      (
        await db
          .prepare("SELECT owner_id, environment_id, environment_public_key, unlinked_at FROM removed_links WHERE environment_id = ?1 AND (?2 IS NULL OR owner_id = ?2) AND expires_at > ?3")
          .bind(environmentId, ownerId ?? null, now())
          .all<RemovedLink>()
      ).results,

    allocation: ({ ownerId, environmentId }: Key) =>
      db.prepare("SELECT * FROM allocations WHERE owner_id = ? AND environment_id = ?").bind(ownerId, environmentId).first<Allocation>(),
    // Starts or restarts provisioning, bumping the generation so any teardown that hasn't claimed it
    // stands down. Null while a teardown is pending: its tunnel and DNS record must go first, or
    // nothing would refer to them again. The row comes back from the same statement, so two
    // requests starting at once each get their own generation; a separate read could see the other's.
    beginAllocation: (key: Key, fields: { hostname: string; httpBaseUrl: string; originHost: string; originPort: number }) =>
      db
        .prepare(
          `INSERT INTO allocations (owner_id, environment_id, hostname, http_base_url, origin_host, origin_port, state, generation, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 'provisioning', 1, ?)
           ON CONFLICT (owner_id, environment_id) DO UPDATE SET origin_host = excluded.origin_host, origin_port = excluded.origin_port,
             state = 'provisioning', generation = allocations.generation + 1, updated_at = excluded.updated_at
           WHERE allocations.state <> 'deleting'
           RETURNING *`,
        )
        .bind(key.ownerId, key.environmentId, fields.hostname, fields.httpBaseUrl, fields.originHost, fields.originPort, iso())
        .first<Allocation>(),
    // Records each external resource as soon as it exists, so a retry reuses it. False when the
    // allocation is no longer at `generation`: something took it, and nothing recorded the resource.
    checkpoint: async (key: Key, generation: number, fields: { tunnelId?: string; dnsRecordId?: string; ready?: boolean }) => {
      const { meta } = await db
        .prepare(
          `UPDATE allocations SET tunnel_id = COALESCE(?, tunnel_id), dns_record_id = COALESCE(?, dns_record_id),
             state = CASE WHEN ? THEN 'ready' ELSE state END,
             tunnel_released_at = CASE WHEN ? THEN NULL ELSE tunnel_released_at END, updated_at = ?
           WHERE owner_id = ? AND environment_id = ? AND generation = ?`,
        )
        .bind(fields.tunnelId ?? null, fields.dnsRecordId ?? null, fields.ready ? 1 : 0, fields.ready ? 1 : 0, iso(), key.ownerId, key.environmentId, generation)
        .run();
      return meta.changes === 1;
    },
    allocationByTunnel: (tunnelId: string) => db.prepare("SELECT * FROM allocations WHERE tunnel_id = ?").bind(tunnelId).first<Allocation>(),
    allocationByHostname: (hostname: string) => db.prepare("SELECT * FROM allocations WHERE hostname = ?").bind(hostname).first<Allocation>(),
    // The host can replace its tunnel. Bumps the generation, so a reclaim that read the allocation
    // before this can't go on to delete the tunnel the host just showed it's using.
    registerRecovery: (key: Key, generation: number) =>
      db
        .prepare("UPDATE allocations SET recovery_registered_at = ?, generation = generation + 1, updated_at = ? WHERE owner_id = ? AND environment_id = ? AND generation = ?")
        .bind(iso(), iso(), key.ownerId, key.environmentId, generation)
        .run()
        .then(({ meta }) => meta.changes === 1),
    // Claims the allocation's tunnel for reclaim at the generation and tunnel the sweep read. The
    // tunnel ID is cleared before deleting it, so nothing hands out an address for a tunnel going away.
    async claimTunnelRelease(key: Key, generation: number, tunnelId: string) {
      const { meta } = await db
        .prepare(
          `UPDATE allocations SET tunnel_id = NULL, tunnel_released_at = ?, generation = generation + 1, updated_at = ?
           WHERE owner_id = ? AND environment_id = ? AND generation = ? AND tunnel_id = ? AND state = 'ready'`,
        )
        .bind(iso(), iso(), key.ownerId, key.environmentId, generation, tunnelId)
        .run();
      return meta.changes === 1;
    },
    // Undoes a claim whose delete failed, unless something changed the allocation since.
    restoreTunnel: (key: Key, claimedGeneration: number, tunnelId: string) =>
      db
        .prepare("UPDATE allocations SET tunnel_id = ?, tunnel_released_at = NULL, updated_at = ? WHERE owner_id = ? AND environment_id = ? AND generation = ? AND tunnel_id IS NULL")
        .bind(tunnelId, iso(), key.ownerId, key.environmentId, claimedGeneration)
        .run(),
    // Claims the allocation for teardown as the caller read it: at its generation and, for one read
    // pending, only while still pending and due. False when anything changed since, or it isn't due,
    // in which case the caller must not touch the tunnel. `pinnedKey` is the removed link's, kept
    // while the teardown is pending.
    async claimForTeardown(read: Allocation, pinnedKey?: string) {
      const { meta } = await db
        .prepare(
          `UPDATE allocations SET state = 'deleting', generation = generation + 1, updated_at = ?1, teardown_retry_at = ?2, teardown_key = COALESCE(?3, teardown_key)
           WHERE owner_id = ?4 AND environment_id = ?5 AND generation = ?6
             AND (?7 <> 'deleting' OR (state = 'deleting' AND COALESCE(teardown_retry_at, 0) <= ?8))`,
        )
        .bind(iso(), now() + TEARDOWN_GRACE_MS, pinnedKey ?? null, read.owner_id, read.environment_id, read.generation, read.state, now())
        .run();
      return meta.changes === 1;
    },
    // After a failed teardown: the sweep tries again later, waiting twice as long each time.
    deferTeardown: (key: Key, claimedGeneration: number) =>
      db
        .prepare(
          `UPDATE allocations SET teardown_attempts = teardown_attempts + 1,
             teardown_retry_at = ?1 + MIN(?2, ?3 * (1 << MIN(teardown_attempts, 10))), updated_at = ?4
           WHERE owner_id = ?5 AND environment_id = ?6 AND generation = ?7 AND state = 'deleting'`,
        )
        .bind(now(), TEARDOWN_BACKOFF_MAX_MS, TEARDOWN_GRACE_MS, iso(), key.ownerId, key.environmentId, claimedGeneration)
        .run(),
    // Teardowns the sweep may retry now, longest waiting first.
    dueTeardowns: async (limit: number) =>
      (
        await db
          .prepare("SELECT * FROM allocations WHERE state = 'deleting' AND COALESCE(teardown_retry_at, 0) <= ? ORDER BY COALESCE(teardown_retry_at, 0) LIMIT ?")
          .bind(now(), limit)
          .all<Allocation>()
      ).results,
    teardownsForOwner: async (ownerId: string) =>
      (await db.prepare("SELECT * FROM allocations WHERE owner_id = ? AND state = 'deleting'").bind(ownerId).all<Allocation>()).results,
    // This environment's pending teardowns that kept the removed link's key.
    pendingTeardowns: async (environmentId: string) =>
      (await db.prepare("SELECT * FROM allocations WHERE environment_id = ? AND state = 'deleting' AND teardown_key IS NOT NULL").bind(environmentId).all<Allocation>()).results,
    deleteClaimed: (key: Key, claimedGeneration: number) =>
      db.prepare("DELETE FROM allocations WHERE owner_id = ? AND environment_id = ? AND generation = ? AND state = 'deleting'").bind(key.ownerId, key.environmentId, claimedGeneration).run(),

    // A tunnel and DNS record provisioning made for an allocation taken from under it, whose release
    // failed; see migrations/0008_orphaned_tunnels.sql. The sweep retries it like a teardown.
    recordOrphan: (orphan: { ownerId: string; environmentId: string; hostname: string; tunnelId: string | null; dnsRecordId: string | null }) =>
      db
        .prepare("INSERT INTO orphaned_tunnels (owner_id, environment_id, hostname, tunnel_id, dns_record_id, attempts, retry_at) VALUES (?, ?, ?, ?, ?, 1, ?)")
        .bind(orphan.ownerId, orphan.environmentId, orphan.hostname, orphan.tunnelId, orphan.dnsRecordId, now() + TEARDOWN_GRACE_MS)
        .run(),
    dueOrphans: async (limit: number) =>
      (await db.prepare("SELECT * FROM orphaned_tunnels WHERE retry_at <= ? ORDER BY retry_at LIMIT ?").bind(now(), limit).all<OrphanedTunnel>()).results,
    // After another failed release, on the same backoff as a teardown's.
    deferOrphan: (id: number) =>
      db
        .prepare("UPDATE orphaned_tunnels SET attempts = attempts + 1, retry_at = ?1 + MIN(?2, ?3 * (1 << MIN(attempts, 10))) WHERE id = ?4")
        .bind(now(), TEARDOWN_BACKOFF_MAX_MS, TEARDOWN_GRACE_MS, id)
        .run(),
    deleteOrphan: (id: number) => db.prepare("DELETE FROM orphaned_tunnels WHERE id = ?").bind(id).run(),
  };
}

export type RelayStore = ReturnType<typeof createStore>;
