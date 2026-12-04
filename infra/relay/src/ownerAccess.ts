import type { ConnectRole, OrgOwner, Owner } from "@runnerbox/contracts";
import { Refusal } from "./http.ts";
import type { Memberships } from "./membership.ts";
import type { RelayStore } from "./store.ts";

// Whose machines a signed-in person may act on, and as what. Their own, always, as an admin, with
// no call to Clerk. An organization's only after Clerk says, in this request, that they belong to
// it, and with the role Clerk names there. A relay without Clerk's secret key knows no
// organizations and refuses any request that names one.

export type Access = { owner: Owner; role: ConnectRole };

// Lookups are free to the person but count against the Clerk instance's one Backend API limit,
// which every person shares, so each person gets a fair part of it.
export const MEMBERSHIP_LOOKUPS_PER_MEMBER_PER_MINUTE = 120;

export function ownerAccess(deps: { memberships: Memberships | undefined; store: RelayStore }) {
  async function membershipsOf(userId: string) {
    if (!deps.memberships) return [];
    if (!(await deps.store.countWithin(`membership:${userId}`, 60_000, MEMBERSHIP_LOOKUPS_PER_MEMBER_PER_MINUTE))) throw new Refusal(429, "rate_limited");
    return deps.memberships.of(userId);
  }

  return {
    // The person first, then each organization in Clerk's order, with its name for pickers.
    async reachable(userId: string): Promise<ReadonlyArray<Access & { name: string }>> {
      const personal = { owner: { kind: "user", id: userId }, role: "admin", name: "Personal" } as const;
      const orgs = await membershipsOf(userId);
      return [personal, ...orgs.map(({ orgId, name, role }) => ({ owner: { kind: "org" as const, id: orgId }, role, name }))];
    },

    // The owner a request names, or the person's own when it names none, if they hold at least `need` there.
    async resolve(userId: string, org: OrgOwner | undefined, need: ConnectRole): Promise<Access> {
      if (!org) return { owner: { kind: "user", id: userId }, role: "admin" };
      if (!deps.memberships) throw new Refusal(403, "organizations_not_configured");
      const membership = (await membershipsOf(userId)).find((each) => each.orgId === org.id);
      if (!membership) throw new Refusal(403, "not_a_member");
      if (need === "admin" && membership.role !== "admin") throw new Refusal(403, "admin_required");
      return { owner: org, role: membership.role };
    },
  };
}

export type OwnerAccess = ReturnType<typeof ownerAccess>;
