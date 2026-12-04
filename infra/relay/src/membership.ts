import { type ConnectRole, OrgId } from "@runnerbox/contracts";
import * as Schema from "effect/Schema";
import { Refusal } from "./http.ts";

// Which organizations a person belongs to, and their role in each, read from Clerk's Backend API
// every time a request needs it. Nothing is cached and no token claim is read: a token keeps its
// `org_id` for a day after the person leaves, while this answer changes at once. Only Clerk's two
// default roles mean anything: `org:admin` is an admin, and any other role a member. If Clerk can't
// answer, the request is refused.

export type Membership = { orgId: string; name: string; role: ConnectRole };

export interface Memberships {
  of(userId: string): Promise<ReadonlyArray<Membership>>;
}

const PAGE = 100;
// Far past what anyone belongs to, so one person can't make the relay page through Clerk without end.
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
      try {
        for (let index = 0; index < MAX_PAGES; index++) {
          const { data, total_count } = await page(userId, index * PAGE);
          for (const { role, organization } of data) {
            // An ID that isn't Clerk's shape never becomes an owner, so it can't reach a key or a query.
            if (isOrgId(organization.id)) memberships.push({ orgId: organization.id, name: organization.name.slice(0, 128), role: role === "org:admin" ? "admin" : "member" });
          }
          if (data.length < PAGE || (index + 1) * PAGE >= total_count) break;
        }
      } catch (error) {
        throw error instanceof Refusal ? error : unavailable();
      }
      return memberships;
    },
  };
}
