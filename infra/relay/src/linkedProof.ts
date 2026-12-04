import { boundedLifetime, verifyJwt } from "@runnerbox/connect/jwt";
import { environmentAudience } from "@runnerbox/contracts";
import * as Schema from "effect/Schema";
import { decodeJwt } from "jose";
import { Refusal } from "./http.ts";
import type { RelayStore } from "./store.ts";

// A request a linked environment signed with its pinned key, for its link's owner, as the GitHub
// routes take them: at most 120 seconds to live and spent once. `name` is the route's, in its
// refusal and in the IDs it spends. A missing link is refused like a bad signature, so a caller
// can't learn which owner and environment pairs are linked.

const PROOF_SECONDS = 120;

type Claims = { sub: string; jti: string; iat: number; exp: number; cloudUserId: string; environmentId: string };

export async function linkedProof<S extends Schema.Top & { readonly DecodingServices: never; readonly Type: Claims }>(
  deps: { store: RelayStore; issuer: string; now: () => number },
  input: { proof: string; typ: string; schema: S; name: string },
): Promise<S["Type"]> {
  const invalid = new Refusal(400, `${input.name}_proof_invalid`);
  let claimed: S["Type"];
  try {
    claimed = Schema.decodeUnknownSync(input.schema)(decodeJwt(input.proof));
  } catch {
    throw invalid;
  }
  // `cloudUserId` is the owner's ID, a person's or an organization's; links are found by it alone.
  const link = await deps.store.link({ ownerId: claimed.cloudUserId, environmentId: claimed.environmentId });
  const verified = link
    ? await verifyJwt({ publicKey: link.environment_public_key, token: input.proof, typ: input.typ, issuer: environmentAudience(claimed.environmentId), audience: deps.issuer, now: deps.now() }).catch(() => null)
    : null;
  if (!verified || claimed.sub !== claimed.environmentId || !boundedLifetime(claimed, deps.now(), PROOF_SECONDS)) throw invalid;
  if (!(await deps.store.consumeOnce(`github-${input.name}:${claimed.environmentId}:${claimed.jti}`, claimed.exp * 1000))) throw new Refusal(400, "replayed");
  return claimed;
}
