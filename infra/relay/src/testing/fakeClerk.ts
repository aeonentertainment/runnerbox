import type { ConnectRole } from "@runnerbox/contracts";
import { clerkObjects } from "../clerkObjects.ts";
import { clerkMemberships } from "../membership.ts";

// Clerk's Backend API for organization memberships, and for whether a person or organization
// exists, as tables a test changes between calls, read by the relay's real clients. It answers in
// Clerk's shape, a page at a time, only to the secret key, and can be taken down or made to fail.
// `lookups` counts what the relay asked.
export function fakeClerk(secretKey = "sk_test_example") {
  const apiBase = "https://api.clerk.example.com";
  const names = new Map<string, string>();
  const members = new Map<string, Map<string, ConnectRole>>();
  const gone = new Set<string>();
  const state = { down: false, status: 200, lookups: 0 };

  const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    state.lookups++;
    if (state.down) throw new TypeError("fetch failed");
    if (state.status !== 200) return Response.json({ errors: [{ code: "internal_clerk_error" }] }, { status: state.status });
    if (new Headers(init?.headers).get("authorization") !== `Bearer ${secretKey}`) return Response.json({ errors: [{ code: "authentication_invalid" }] }, { status: 401 });
    const url = new URL(input instanceof Request ? input.url : input);
    const object = /^\/v1\/(organizations|users)\/([^/]+)$/.exec(url.pathname);
    if (object) {
      const id = decodeURIComponent(object[2]!);
      return gone.has(id) ? Response.json({ errors: [{ code: "resource_not_found" }] }, { status: 404 }) : Response.json({ object: object[1] === "users" ? "user" : "organization", id });
    }
    const userId = /^\/v1\/users\/([^/]+)\/organization_memberships$/.exec(url.pathname)?.[1];
    if (!userId) return Response.json({ errors: [{ code: "resource_not_found" }] }, { status: 404 });
    const all = [...(members.get(decodeURIComponent(userId)) ?? [])].map(([orgId, role]) => ({
      object: "organization_membership",
      id: `orgmem_${orgId}`,
      role: role === "admin" ? "org:admin" : "org:member",
      organization: { object: "organization", id: orgId, name: names.get(orgId) ?? orgId, slug: orgId },
    }));
    const limit = Number(url.searchParams.get("limit") ?? 10);
    const offset = Number(url.searchParams.get("offset") ?? 0);
    return Response.json({ data: all.slice(offset, offset + limit), total_count: all.length });
  };

  return {
    memberships: clerkMemberships({ secretKey, fetch, apiBase }),
    objects: clerkObjects({ secretKey, fetch, apiBase }),
    state,
    // Adds the person, or changes their role.
    set(userId: string, orgId: string, role: ConnectRole, name = "Example") {
      names.set(orgId, name);
      members.set(userId, (members.get(userId) ?? new Map()).set(orgId, role));
    },
    remove(userId: string, orgId: string) {
      members.get(userId)?.delete(orgId);
    },
    // Deletes a person or an organization, with every membership it had.
    delete(id: string) {
      gone.add(id);
      members.delete(id);
      for (const orgs of members.values()) orgs.delete(id);
    },
  };
}
