import type { ConnectRole } from "@runnerbox/contracts";
import { clerkObjects } from "../clerkObjects.ts";
import { clerkSubscriptions } from "../clerkSubscriptions.ts";
import { clerkMemberships } from "../membership.ts";

type Item = { slug: string; status: string; freeTrial?: boolean; isDefault?: boolean };

// Clerk's Backend API for organization memberships, for whether a person or organization exists,
// and for the Billing plans each holds, as tables a test changes between calls, read by the relay's
// real clients. It answers in Clerk's shape, a page at a time, only to the secret key, and can be
// taken down or made to fail. `lookups` counts what the relay asked; `billingLookups` counts plan
// lookups alone, and `billing` breaks only those. An owner never subscribed holds the instance's
// default free plan, one `active` item, as a development instance answers.
export function fakeClerk(secretKey = "sk_test_example") {
  const apiBase = "https://api.clerk.example.com";
  const names = new Map<string, string>();
  const members = new Map<string, Map<string, ConnectRole>>();
  const gone = new Set<string>();
  // Subscription items by path, `users/<id>` or `organizations/<id>`.
  const subscriptions = new Map<string, Array<Item>>();
  const freePlan = (path: string): Array<Item> => [{ slug: path.startsWith("users/") ? "free_user" : "free_org", status: "active", isDefault: true }];
  const state: { down: boolean; status: number; lookups: number; billingLookups: number; billing: "ok" | "down" | "hang" | "nonsense" | "error" } = {
    down: false,
    status: 200,
    lookups: 0,
    billingLookups: 0,
    billing: "ok",
  };

  const billing = (path: string, signal: AbortSignal | null | undefined): Promise<Response> => {
    state.billingLookups++;
    if (state.billing === "down") return Promise.reject(new TypeError("fetch failed"));
    if (state.billing === "error") return Promise.resolve(Response.json({ errors: [{ code: "internal_clerk_error" }] }, { status: 500 }));
    if (state.billing === "nonsense") return Promise.resolve(Response.json({ subscription_items: "pro" }));
    if (state.billing === "hang") return new Promise((_, reject) => signal?.addEventListener("abort", () => reject(signal.reason)));
    const items = (subscriptions.get(path) ?? freePlan(path)).map(({ slug, status, freeTrial = false, isDefault = false }, index) => ({
      object: "commerce_subscription_item",
      id: `csubi_${index}`,
      status,
      is_free_trial: freeTrial,
      plan: { object: "commerce_plan", slug, is_default: isDefault },
    }));
    return Promise.resolve(Response.json({ object: "commerce_subscription", id: "csub_1", status: "active", subscription_items: items }));
  };

  const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    state.lookups++;
    if (state.down) throw new TypeError("fetch failed");
    if (state.status !== 200) return Response.json({ errors: [{ code: "internal_clerk_error" }] }, { status: state.status });
    if (new Headers(init?.headers).get("authorization") !== `Bearer ${secretKey}`) return Response.json({ errors: [{ code: "authentication_invalid" }] }, { status: 401 });
    const url = new URL(input instanceof Request ? input.url : input);
    const billed = /^\/v1\/((?:users|organizations)\/[^/]+)\/billing\/subscription$/.exec(url.pathname)?.[1];
    if (billed) return billing(decodeURIComponent(billed), init?.signal);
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
    subscriptions: clerkSubscriptions({ secretKey, fetch, apiBase, timeoutMs: 50 }),
    state,
    // The plans a person or organization is subscribed to, each with its item's status.
    subscribe(owner: { kind: "user" | "org"; id: string }, items: Array<Item>) {
      subscriptions.set(`${owner.kind === "org" ? "organizations" : "users"}/${owner.id}`, items);
    },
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
