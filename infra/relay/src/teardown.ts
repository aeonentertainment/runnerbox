import { Refusal } from "./http.ts";
import type { Allocation, RelayStore } from "./store.ts";
import { RateLimited, type TunnelProvider } from "./tunnels.ts";

// Deleting a link's tunnel and DNS record, which every unlink path ends with: the machine's own,
// an admin's, and Clerk's webhook. A failure here mustn't strand what the link held: the
// allocation stays `deleting`, and the scheduled sweep retries it, backing off after each failure,
// until Cloudflare has deleted both (a 404 counts as deleted). Every claim is made on the row as it
// was read, so a teardown never touches a tunnel a relink made since.

type Deps = { store: RelayStore; tunnels: TunnelProvider };
type Key = { ownerId: string; environmentId: string };
export type TeardownOutcome = "released" | "deferred" | "limited" | "unclaimed";

// How many pending teardowns one sweep retries, under Cloudflare's API limit with room to spare.
const TEARDOWNS_PER_SWEEP = 20;
// A claim fails only when a concurrent request changed the allocation, so a few reads settle it.
const CLAIM_TRIES = 3;

// Ends a link and starts its teardown. The allocation is claimed before `deleteLink` runs, so a
// relink racing this either changed it first (and the claim is made again on the new row) or finds
// it `deleting` and waits for the teardown; a link is never left without its allocation.
export async function unlinkAndRelease(deps: Deps, key: Key, deleteLink: () => Promise<unknown>, pinnedKey: string): Promise<TeardownOutcome> {
  for (let tries = 0; tries < CLAIM_TRIES; tries++) {
    const allocation = await deps.store.allocation(key);
    // Nothing to claim: no tunnel was made, or a teardown is already pending and the sweep has it.
    if (!allocation || allocation.state === "deleting") {
      await deleteLink();
      return "unclaimed";
    }
    if (await deps.store.claimForTeardown(allocation, pinnedKey)) {
      await deleteLink();
      return finish(deps, key, allocation.generation + 1);
    }
  }
  throw new Refusal(409, "link_busy");
}

// Retries a pending teardown read as `allocation`, only if it's still pending at that generation
// and due; otherwise "unclaimed", and Cloudflare isn't asked.
export async function releaseAllocation(deps: Deps, allocation: Allocation): Promise<TeardownOutcome> {
  if (!(await deps.store.claimForTeardown(allocation))) return "unclaimed";
  return finish(deps, { ownerId: allocation.owner_id, environmentId: allocation.environment_id }, allocation.generation + 1);
}

// Deletes what the claimed row holds, read again after the claim so a tunnel recorded in between
// isn't missed.
async function finish(deps: Deps, key: Key, claimed: number): Promise<TeardownOutcome> {
  const allocation = await deps.store.allocation(key);
  if (allocation?.generation !== claimed) return "unclaimed";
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
    const outcome = await releaseAllocation(deps, allocation);
    if (outcome === "released") result.released++;
    if (outcome === "deferred" || outcome === "limited") result.deferred++;
    if (outcome === "limited") {
      result.truncated = true;
      break;
    }
  }
  return result;
}
