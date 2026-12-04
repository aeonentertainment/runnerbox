import { CONNECT_TYP, environmentAudience, OrgId, RevokeResponse, UserId } from "@runnerbox/contracts";
import * as Schema from "effect/Schema";
import type { ClerkObjects } from "./clerkObjects.ts";
import { json, Refusal } from "./http.ts";
import type { Link, RelayStore } from "./store.ts";
import { readCapped } from "./readCapped.ts";
import { verifySvix } from "./svixSignature.ts";

// Clerk telling the relay that a membership, an organization or a person changed, through a
// Svix-signed webhook: within 5 minutes and used once. What an event says only starts the work.
// - A membership removed or changed: each of the organization's linked machines is told to end the
//   sessions that member holds there, dated now (RevokeProofPayload). That can only remove, and the
//   member's next connect asks Clerk for their role, so nothing is read first.
// - An organization or a person deleted: Clerk's Backend API must say it's gone before the relay
//   unlinks its machines, releases their tunnels and drops its Slack destination.
// A machine that's off misses its revoke; the sessions it holds then end at their own expiry.

export type ClerkWebhookConfig = { secret: string; clerk: ClerkObjects };

type Deps = {
  webhook: ClerkWebhookConfig | undefined;
  store: RelayStore;
  issuer: string;
  now: () => number;
  sign: (typ: string, payload: Record<string, unknown>) => Promise<string>;
  // POSTs a signed request to a linked machine at the relay's own address for it, with a short
  // timeout and no redirect; throws when the machine doesn't answer.
  deliver: (link: Link, path: string, proof: string) => Promise<unknown>;
  // Unlinks a machine without it, releasing everything the link holds and keeping its key so the
  // machine's next call is answered link_removed.
  removeLink: (link: Link) => Promise<void>;
  // Retries the owner's teardowns that Cloudflare failed and are due; how many are still pending.
  finishTeardowns: (ownerId: string) => Promise<number>;
  dropSlackDestination: (ownerId: string) => Promise<void>;
};

const MAX_BODY_BYTES = 256 * 1024;
const REVOKE_SECONDS = 60;

const Event = Schema.Union([
  Schema.Struct({
    type: Schema.Literals(["organizationMembership.deleted", "organizationMembership.updated"]),
    data: Schema.Struct({ organization: Schema.Struct({ id: OrgId }), public_user_data: Schema.Struct({ user_id: UserId }) }),
  }),
  Schema.Struct({ type: Schema.Literal("organization.deleted"), data: Schema.Struct({ id: OrgId }) }),
  Schema.Struct({ type: Schema.Literal("user.deleted"), data: Schema.Struct({ id: UserId }) }),
]);
const decodeEvent = Schema.decodeUnknownOption(Schema.fromJsonString(Event));
const decodeRevoked = Schema.decodeUnknownSync(RevokeResponse);

export function clerkWebhookRoutes(deps: Deps): Record<string, (request: Request) => Promise<Response>> {
  const { store, issuer, now } = deps;
  const seconds = () => Math.floor(now() / 1000);
  const webhook = () => {
    if (!deps.webhook) throw new Refusal(404, "clerk_webhook_not_configured");
    return deps.webhook;
  };

  async function revokeMember(orgId: string, memberId: string) {
    const links = await store.linksForOwners([orgId]);
    const changedAt = seconds();
    const revoked = await Promise.all(
      links.map(async (link) => {
        const proof = await deps.sign(CONNECT_TYP.revoke, {
          iss: issuer,
          aud: environmentAudience(link.environment_id),
          sub: memberId,
          jti: crypto.randomUUID(),
          iat: changedAt,
          exp: changedAt + REVOKE_SECONDS,
          environmentId: link.environment_id,
          owner: { kind: "org", id: orgId },
          changedAt,
        });
        return deps.deliver(link, "/api/connect/revoke", proof).then((answer) => decodeRevoked(answer).revoked, () => null);
      }),
    );
    return { machines: links.length, reached: revoked.filter((each) => each !== null).length };
  }

  async function removeOwner(owner: { kind: "user" | "org"; id: string }) {
    if (!(await webhook().clerk.isGone(owner))) return { removed: 0, stillExists: true };
    const links = await store.linksForOwners([owner.id]);
    // Together, so machines that are off cost one push timeout, not one each, inside Svix's own.
    await Promise.all(links.map((link) => deps.removeLink(link)));
    await deps.dropSlackDestination(owner.id);
    // A tunnel or DNS record Cloudflare didn't delete fails the delivery, so Svix's retry, as well
    // as the sweep, finishes it; the retry finds the links gone and only retries what's due.
    if ((await deps.finishTeardowns(owner.id)) > 0) throw new Refusal(503, "teardown_pending");
    return { removed: links.length };
  }

  return {
    "POST /v1/clerk/webhook": async (request) => {
      const { secret } = webhook();
      const raw = await readCapped(request, MAX_BODY_BYTES);
      if (!raw) throw new Refusal(413, "too_large");
      const body = new TextDecoder().decode(raw);
      const id = await verifySvix({ secret, headers: request.headers, body, nowSeconds: seconds() });
      if (!id) throw new Refusal(401, "signature_invalid");
      const key = `svix:${id}`;
      // Kept well past the 5 minutes either side of now that a signed message is good for, so it
      // can't be spent twice.
      if (!(await store.consumeOnce(key, now() + 15 * 60_000))) return json({ outcome: "duplicate" });
      const event = decodeEvent(body);
      if (event._tag === "None") return json({ outcome: "ignored" });
      const { value } = event;
      try {
        if (value.type === "organization.deleted") return json({ outcome: "handled", ...(await removeOwner({ kind: "org", id: value.data.id })) });
        if (value.type === "user.deleted") return json({ outcome: "handled", ...(await removeOwner({ kind: "user", id: value.data.id })) });
        return json({ outcome: "handled", ...(await revokeMember(value.data.organization.id, value.data.public_user_data.user_id)) });
      } catch (error) {
        // Clerk couldn't say; Svix retries a failed delivery, so it may be spent again.
        await store.releaseOnce(key);
        throw error;
      }
    },
  };
}
