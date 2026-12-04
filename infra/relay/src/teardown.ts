import type { Allocation, RelayStore } from "./store.ts";
import { RateLimited, type TunnelProvider } from "./tunnels.ts";

// Deleting a link's tunnel and DNS record, which every unlink path ends with: the machine's own,
// an admin's, and Clerk's webhook. The link is gone first, so a failure here mustn't strand what
// it held: the allocation stays `deleting`, and the scheduled sweep retries it, backing off after
// each failure, until Cloudflare has deleted both (a 404 counts as deleted).

type Deps = { store: RelayStore; tunnels: TunnelProvider };
type Key = { ownerId: string; environmentId: string };

// How many pending teardowns one sweep retries, under Cloudflare's API limit with room to spare.
const TEARDOWNS_PER_SWEEP = 20;

// Claims the allocation at the generation it reads, so a stale teardown never deletes a newer
// tunnel, then deletes it. "deferred" and "limited" (Cloudflare's rate limit) mean the sweep will
// retry it.
export async function releaseAllocation(deps: Deps, key: Key, pinnedKey?: string): Promise<"released" | "deferred" | "limited" | "unclaimed"> {
  const allocation = await deps.store.allocation(key);
  if (!allocation || !(await deps.store.claimForTeardown(key, allocation.generation, pinnedKey))) return "unclaimed";
  return finish(deps, key, allocation);
}

async function finish(deps: Deps, key: Key, allocation: Allocation) {
  const claimed = allocation.generation + 1;
  try {
    await deps.tunnels.release({ tunnelId: allocation.tunnel_id, dnsRecordId: allocation.dns_record_id });
  } catch (error) {
    await deps.store.deferTeardown(key, claimed);
    console.error("relay teardown deferred", error instanceof Error ? error.name : "unknown");
    return error instanceof RateLimited ? "limited" : "deferred";
  }
  await deps.store.deleteClaimed(key, claimed);
  return "released";
}

export type TeardownResult = { due: number; released: number; deferred: number; truncated: boolean };

// The sweep's part: retries pending teardowns that are due, a bounded number per run, stopping at
// Cloudflare's rate limit.
export async function retryTeardowns(deps: Deps): Promise<TeardownResult> {
  const due = await deps.store.dueTeardowns(TEARDOWNS_PER_SWEEP);
  const result: TeardownResult = { due: due.length, released: 0, deferred: 0, truncated: due.length === TEARDOWNS_PER_SWEEP };
  for (const allocation of due) {
    const outcome = await releaseAllocation(deps, { ownerId: allocation.owner_id, environmentId: allocation.environment_id });
    if (outcome === "released") result.released++;
    if (outcome === "deferred" || outcome === "limited") result.deferred++;
    if (outcome === "limited") {
      result.truncated = true;
      break;
    }
  }
  return result;
}
