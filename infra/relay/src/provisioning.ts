import { Refusal } from "./http.ts";
import type { Allocation, RelayStore } from "./store.ts";
import { releaseOrphan } from "./teardown.ts";
import type { Provisioned, TunnelOrigin, TunnelProvider } from "./tunnels.ts";

// Making an allocation's tunnel and DNS record, for a link and for a replacement tunnel. Each is
// recorded at the generation provisioning began at; a record that changes nothing means an unlink
// or a newer link took the allocation meanwhile, and what this made would belong to nobody.

type Deps = { store: RelayStore; tunnels: TunnelProvider };
type Ids = { tunnelId: string | null; dnsRecordId: string | null };

// Stops provisioning at what it just made, which the allocation no longer has room for.
class Taken extends Error {
  constructor() {
    super("allocation taken during provisioning");
  }
}

// Makes or reuses `allocation`'s tunnel and DNS record, recording each as soon as it exists so a
// retry reuses it and a teardown deletes it; a record is only ever reused by the ID recorded, never
// found by name. A provider failure is 502. If the allocation was taken, whatever this made that
// the allocation doesn't refer to now is deleted, or left for the sweep, and the answer is 409,
// never a connector token for a tunnel nobody owns.
export async function provisionAllocation(deps: Deps, allocation: Allocation, input: { name: string; origin: TunnelOrigin; existing: Ids }): Promise<Provisioned> {
  const key = { ownerId: allocation.owner_id, environmentId: allocation.environment_id };
  // Only what this call made: existing IDs were the allocation's before it began, so whoever took
  // the allocation has them.
  const made: Ids = { tunnelId: null, dnsRecordId: null };
  let provisioned: Provisioned;
  try {
    provisioned = await deps.tunnels.provision({
      name: input.name,
      hostname: allocation.hostname,
      origin: input.origin,
      existing: input.existing,
      onTunnel: async (tunnelId) => {
        made.tunnelId = tunnelId;
        if (!(await deps.store.checkpoint(key, allocation.generation, { tunnelId }))) throw new Taken();
      },
      onDnsRecord: async (dnsRecordId) => {
        made.dnsRecordId = dnsRecordId;
        if (!(await deps.store.checkpoint(key, allocation.generation, { dnsRecordId }))) throw new Taken();
      },
    });
  } catch (error) {
    if (error instanceof Taken) return interrupted(deps, allocation, made);
    throw new Refusal(502, "tunnel_provisioning_failed");
  }
  if (!(await deps.store.checkpoint(key, allocation.generation, { tunnelId: provisioned.tunnelId, dnsRecordId: provisioned.dnsRecordId, ready: true }))) {
    return interrupted(deps, allocation, made);
  }
  return provisioned;
}

// Deletes what this provisioning made, except anything the allocation now refers to: a pending
// teardown will delete that, or a newer link adopted it.
async function interrupted(deps: Deps, allocation: Allocation, made: Ids): Promise<never> {
  const current = await deps.store.allocation({ ownerId: allocation.owner_id, environmentId: allocation.environment_id });
  await releaseOrphan(deps, {
    ownerId: allocation.owner_id,
    environmentId: allocation.environment_id,
    hostname: allocation.hostname,
    tunnelId: made.tunnelId !== current?.tunnel_id ? made.tunnelId : null,
    dnsRecordId: made.dnsRecordId !== current?.dns_record_id ? made.dnsRecordId : null,
  });
  throw new Refusal(409, "provisioning_interrupted");
}
