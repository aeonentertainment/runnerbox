import { type ConnectRole, OrgId } from "@runnerbox/contracts";
import * as Schema from "effect/Schema";
import { Refusal } from "./http.ts";

// Which organizations a person belongs to, and their role in each, read from Clerk's Backend API
// every time a request needs it. Nothing is cached and no token claim is read: a token keeps its
// `org_id` for a day after the person leaves, while this answer changes at once. `org:admin` is an
// admin, and every other role a member, including a custom role meant for less. If Clerk can't
// answer, the request is refused.

export type Membership = { orgId: string; name: string; role: ConnectRole };

export interface Memberships {
  of(userId: string): Promise<ReadonlyArray<Membership>>;
}

const PAGE = 100;
// 1,000 organizations, far past what anyone belongs to, so one person can't make the relay page
// through Clerk without end. A person in more is refused, never shown some of them.
const MAX_PAGES = 10;
const TIMEOUT_MS = 5_000;

const Page = Schema.Struct({
  data: Schema.Array(Schema.Struct({ role: Schema.String, organization: Schema.Struct({ id: Schema.String, name: Schema.String }) })),
  total_count: Schema.Number,
});
const decodePage = Schema.decodeUnknownSync(Page);
const isOrgId = Schema.is(OrgId);

export function clerkMemberships(config: { secretKey: string; fetch: typeof fetch; apiBase?: string }): Memberships {
  const base = (config.apiBase ?? "https://api.clerk.com").replace(/\/+$/, "");
  const unavailable = () => new Refusal(503, "membership_unavailable");

  async function page(userId: string, offset: number) {
    const response = await config
      .fetch(`${base}/v1/users/${encodeURIComponent(userId)}/organization_memberships?limit=${PAGE}&offset=${offset}`, {
        headers: { authorization: `Bearer ${config.secretKey}` },
        redirect: "manual",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
      .catch(() => null);
    if (!response?.ok) throw unavailable();
    return decodePage(await response.json().catch(() => null));
  }

  return {
    async of(userId) {
      const memberships: Membership[] = [];
      let read = 0;
      let total = 0;
      try {
        for (let index = 0; index < MAX_PAGES; index++) {
          const { data, total_count } = await page(userId, index * PAGE);
          read += data.length;
          total = total_count;
          for (const { role, organization } of data) {
            // An ID that isn't Clerk's shape never becomes an owner, so it can't reach a key or a query.
            if (isOrgId(organization.id)) memberships.push({ orgId: organization.id, name: organization.name.slice(0, 128), role: role === "org:admin" ? "admin" : "member" });
          }
          if (data.length < PAGE || read >= total_count) break;
        }
      } catch (error) {
        throw error instanceof Refusal ? error : unavailable();
      }
      // A list cut short would silently leave organizations out; refusing says so.
      if (read < total) throw unavailable();
      return memberships;
    },
  };
}
