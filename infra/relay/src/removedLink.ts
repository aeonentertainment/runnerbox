import { boundedLifetime, verifyJwt } from "@runnerbox/connect/jwt";
import { environmentAudience, LINK_REMOVED, LinkRemovedAnswer } from "@runnerbox/contracts";
import * as Schema from "effect/Schema";
import { Refusal } from "./http.ts";
import type { RelayStore } from "./store.ts";

// Tells a machine that its link was removed at the relay without it (410 link_removed, with when),
// so it stops instead of retrying. A route calls this only after its live link refused the proof.
// It answers only a proof that verifies against a removed link's pinned key, with the same claims
// the route checks; anything else returns, and the route refuses as it always has, so the answer
// can't be used to learn which environments were linked.

const encodeAnswer = Schema.encodeSync(LinkRemovedAnswer);

type Claims = { sub: string; iat: number; exp: number; environmentId: string };

export async function refuseIfRemoved(
  deps: { store: RelayStore; issuer: string; now: () => number },
  input: { proof: string; typ: string; claimed: Claims; ownerId?: string; maxSeconds?: number },
) {
  const { claimed } = input;
  if (claimed.sub !== claimed.environmentId || !boundedLifetime(claimed, deps.now(), input.maxSeconds)) return;
  for (const removed of await deps.store.removedLinks(claimed.environmentId, input.ownerId)) {
    const verified = await verifyJwt({ publicKey: removed.environment_public_key, token: input.proof, typ: input.typ, issuer: environmentAudience(claimed.environmentId), audience: deps.issuer, now: deps.now() }).catch(() => null);
    if (verified) throw new Refusal(LINK_REMOVED.status, LINK_REMOVED.error, encodeAnswer({ error: LINK_REMOVED.error, unlinkedAt: new Date(removed.unlinked_at).toISOString() }));
  }
}
