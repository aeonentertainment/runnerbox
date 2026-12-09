import { type ConnectRole, type OrgOwner, OrgId, type Owner } from "@runnerbox/contracts";
import * as Schema from "effect/Schema";
import { Refusal } from "./http.ts";
import type { Memberships } from "./membership.ts";
import type { RelayStore } from "./store.ts";

// Whose machines a signed-in person may act on, and as what. Their own, always, as an admin, with
// no call to Clerk. An organization's only after Clerk says, in this request, that they belong to
// it, and with the role Clerk names there. A relay without Clerk's secret key knows no
// organizations and refuses any request that names one.

export type Access = { owner: Owner; role: ConnectRole };

// Lookups count against the Clerk instance's one Backend API limit (1,000 requests in 10 seconds on
// production), which everyone shares. Each person gets a fair part, and the relay as a whole stays
// well under it, so a crowd of accounts makes organizations unavailable rather than Clerk refusing
// the relay and whatever else uses the instance. Plan lookups (linkCaps.ts) share the relay's part.
// Nothing is cached: a removed member is refused on the very next call.
export const MEMBERSHIP_LOOKUPS_PER_MEMBER_PER_MINUTE = 120;
export const MEMBERSHIP_LOOKUPS_PER_10_SECONDS = 300;

const isOrgId = Schema.is(OrgId);

export function ownerAccess(deps: { memberships: Memberships | undefined; store: RelayStore }) {
  async function membershipsOf(userId: string) {
    if (!deps.memberships) return [];
    if (!(await deps.store.countWithin(`membership:${userId}`, 60_000, MEMBERSHIP_LOOKUPS_PER_MEMBER_PER_MINUTE))) throw new Refusal(429, "rate_limited");
    if (!(await deps.store.countWithin("membership-all", 10_000, MEMBERSHIP_LOOKUPS_PER_10_SECONDS))) throw new Refusal(503, "membership_unavailable");
    return deps.memberships.of(userId);
  }

  const personal = (userId: string) => ({ owner: { kind: "user", id: userId }, role: "admin", name: "Personal" }) as const;

  async function resolve(userId: string, org: OrgOwner | undefined, need: ConnectRole): Promise<Access> {
    if (!org) return { owner: { kind: "user", id: userId }, role: "admin" };
    if (!deps.memberships) throw new Refusal(403, "organizations_not_configured");
    const membership = (await membershipsOf(userId)).find((each) => each.orgId === org.id);
    if (!membership) throw new Refusal(403, "not_a_member");
    if (need === "admin" && membership.role !== "admin") throw new Refusal(403, "admin_required");
    return { owner: org, role: membership.role };
  }

  // The person first, then each organization in Clerk's order, with its name for pickers.
  async function reachable(userId: string): Promise<ReadonlyArray<Access & { name: string }>> {
    const orgs = await membershipsOf(userId);
    return [personal(userId), ...orgs.map(({ orgId, name, role }) => ({ owner: { kind: "org" as const, id: orgId }, role, name }))];
  }

  return {
    reachable,

    // As `reachable`, but when Clerk can't be read, or the lookup limits are spent, the person's
    // own alone, saying the organizations are missing: their own machines never needed Clerk.
    async reachableOrOwn(userId: string) {
      return reachable(userId).then(
        (owners) => ({ owners, organizationsRead: true }),
        (error: unknown) => {
          if (error instanceof Refusal && (error.status === 503 || error.status === 429)) return { owners: [personal(userId)], organizationsRead: false };
          throw error;
        },
      );
    },

    // The owner a request names, or the person's own when it names none, if they hold at least `need` there.
    resolve,

    // Refuses unless the owner is the person, or an organization they're still an admin of.
    async confirmAdmin(userId: string, ownerId: string) {
      if (ownerId === userId) return;
      if (!isOrgId(ownerId)) throw new Refusal(403, "admin_required");
      await resolve(userId, { kind: "org", id: ownerId }, "admin");
    },
  };
}

export type OwnerAccess = ReturnType<typeof ownerAccess>;
