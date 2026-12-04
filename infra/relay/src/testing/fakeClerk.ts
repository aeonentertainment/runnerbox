import type { ConnectRole } from "@runnerbox/contracts";
import { clerkMemberships } from "../membership.ts";

// Clerk's Backend API for organization memberships, as a table a test changes between calls, read
// by the relay's real client. It answers in Clerk's shape, a page at a time, only to the secret
// key, and can be taken down or made to fail. `lookups` counts what the relay asked.
export function fakeClerk(secretKey = "sk_test_example") {
  const names = new Map<string, string>();
  const members = new Map<string, Map<string, ConnectRole>>();
  const state = { down: false, status: 200, lookups: 0 };

  const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    state.lookups++;
    if (state.down) throw new TypeError("fetch failed");
    if (state.status !== 200) return Response.json({ errors: [{ code: "internal_clerk_error" }] }, { status: state.status });
    if (new Headers(init?.headers).get("authorization") !== `Bearer ${secretKey}`) return Response.json({ errors: [{ code: "authentication_invalid" }] }, { status: 401 });
    const url = new URL(input instanceof Request ? input.url : input);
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
    memberships: clerkMemberships({ secretKey, fetch, apiBase: "https://api.clerk.example.com" }),
    state,
    // Adds the person, or changes their role.
    set(userId: string, orgId: string, role: ConnectRole, name = "Example") {
      names.set(orgId, name);
      members.set(userId, (members.get(userId) ?? new Map()).set(orgId, role));
    },
    remove(userId: string, orgId: string) {
      members.get(userId)?.delete(orgId);
    },
  };
}
