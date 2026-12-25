import { createHash } from "node:crypto";
import { generateSigningKeyPair, signJwt } from "@runnerbox/connect/jwt";
import { CONNECT_TYP, environmentAudience, ORGANIZATIONS_HEADER } from "@runnerbox/contracts";
import type { IdentityVerifier } from "../identity.ts";
import type { Subscriptions } from "../clerkSubscriptions.ts";
import type { PlanCaps } from "../linkCaps.ts";
import { planLinkLimits } from "../planLimits.ts";
import { createRelay } from "../relay.ts";
import { createStore, type D1Like } from "../store.ts";
import { fakeClerk } from "./fakeClerk.ts";
import { fakeMachines } from "./fakeMachine.ts";
import { fakeIdentity, fakeTunnels } from "./fakes.ts";
import { sqliteD1 } from "./sqliteD1.ts";
import { WEBHOOK_SECRET } from "./svix.ts";

// A relay with organizations, against a fake of Clerk's Backend API that the relay's real clients
// read, and machines that answer as a server that knows owners. Alice is an admin of the
// organization, Bob a member, Carol an outsider, and Dave belongs to none.

export const ISSUER = "https://relay.example.com";
export const ORG = "org_example";
export const org = { kind: "org", id: ORG } as const;
export const TUNNEL = "https://tunnel.example.net";
export const sealingKey = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
export const hostnameFor = (ownerId: string, environmentId: string) => `rbx-${createHash("sha256").update(`${ownerId}\0${environmentId}`).digest("hex").slice(0, 16)}.example.net`;

export type Body = Record<string, unknown> & { error?: string };

const planCaps = (value: string | undefined, subscriptions: Subscriptions): PlanCaps | undefined => {
  const limits = planLinkLimits(value);
  return limits && { limits, subscriptions };
};

// Everyone signs in with `token-<name>` as `user_<name>`.
const people = fakeIdentity(new Proxy<Record<string, string>>({}, { get: (_, token) => (typeof token === "string" && token.startsWith("token-") ? `user_${token.slice(6)}` : undefined) }));

// A clock that stands still at the moment it's made. The relay's rate limits count in fixed windows
// of its clock, so a test of a budget that crossed into the next one on a slow machine would see the
// budget come back; such a test runs the relay on this.
export const stillClock = () => {
  const at = Date.now();
  return () => at;
};

// `plans` is PLAN_LINK_LIMITS as the operator writes it, and `ceiling` FREE_LINK_CEILING as read.
export async function setUp(options: { clerk?: boolean; webhook?: boolean; plans?: string; ceiling?: number; identity?: IdentityVerifier; now?: () => number; db?: D1Like } = {}) {
  const now = options.now ?? Date.now;
  const keys = await generateSigningKeyPair();
  const store = createStore(options.db ?? sqliteD1(), now);
  const clerk = fakeClerk();
  clerk.set("user_alice", ORG, "admin");
  clerk.set("user_bob", ORG, "member");
  const machines = fakeMachines({ issuer: ISSUER, publicKey: keys.publicKey });
  const tunnels = fakeTunnels(() => TUNNEL);
  const slackPosts: string[] = [];
  const relay = createRelay({
    config: { issuer: ISSUER, signingPrivateKey: keys.privateKey, signingPublicKey: keys.publicKey, clerkFrontendApi: "clerk.example.com", cliClientId: "cli", desktopClientId: "desktop", tunnelBaseDomain: "example.net", requireHttps: false, cleanupMode: "off" },
    memberships: options.clerk === false ? undefined : clerk.memberships,
    clerkWebhook: options.clerk === false || options.webhook === false ? undefined : { secret: WEBHOOK_SECRET, clerk: clerk.objects },
    plans: planCaps(options.plans, clerk.subscriptions),
    freeLinkCeiling: options.ceiling,
    slack: { clientId: "client", clientSecret: "secret", signingSecret: "signing", sealingKey },
    store,
    identity: options.identity ?? people,
    tunnels: tunnels.provider,
    now,
    fetch: async (input, init) => {
      if (String(input).endsWith("/oauth.v2.access")) {
        return Response.json({ ok: true, access_token: "xoxb-token", team: { id: "T1", name: "Elsewhere" }, incoming_webhook: { url: "https://hooks.slack.com/services/T1/B1/x", channel: "#theirs" } });
      }
      if (String(input).startsWith("https://slack.com/")) return Response.json({ ok: true });
      if (String(input).startsWith("https://hooks.slack.com/")) {
        slackPosts.push(String(init?.body));
        return new Response("ok");
      }
      return machines.fetch(input, init);
    },
  });
  const call = async (token: string | null, method: string, path: string, body?: object) => {
    const response = await relay.fetch(
      new Request(`${ISSUER}${path}`, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) }),
    );
    return { status: response.status, body: (await response.json()) as Body };
  };
  const linkProof = (key: { publicKey: string; privateKey: string }, environmentId: string, challenge: unknown, owner?: object) => {
    const iat = Math.floor(now() / 1000);
    return signJwt({
      privateKey: key.privateKey,
      typ: CONNECT_TYP.linkProof,
      payload: {
        iss: environmentAudience(environmentId), aud: ISSUER, sub: environmentId, jti: crypto.randomUUID(), iat, exp: iat + 120,
        challenge, environmentId, environmentPublicKey: key.publicKey,
        descriptor: { environmentId, label: "example", serverVersion: "0.0.0", protocolVersion: 1 },
        origin: { localHttpHost: "127.0.0.1", localHttpPort: 4518 },
        ...(owner ? { owner } : {}),
      },
    });
  };
  // A new machine linked by `token`'s holder for `owner`, its proof naming `proofOwner`, or none for null.
  const link = async (token: string, environmentId: string, owner?: object, proofOwner: object | null = owner ?? null) => {
    const key = await machines.add(environmentId);
    const challenge = await call(token, "POST", "/v1/link/challenge", owner ? { owner } : undefined);
    if (challenge.status !== 200) return { ...challenge, key };
    return { ...(await call(token, "POST", "/v1/link", { proof: await linkProof(key, environmentId, challenge.body.challenge, proofOwner ?? undefined) })), key };
  };
  const environments = async (token: string) => (await call(token, "GET", "/v1/environments")).body as unknown as Array<Body>;
  // The environments listed, and whether the relay said organizations were left out.
  const listed = async (token: string) => {
    const response = await relay.fetch(new Request(`${ISSUER}/v1/environments`, { headers: { authorization: `Bearer ${token}` } }));
    const body = (await response.json()) as Array<Body>;
    return { ids: body.map((each) => each.environmentId), organizations: response.headers.get(ORGANIZATIONS_HEADER) };
  };
  const connect = (token: string, environmentId: string, owner?: object) => call(token, "POST", `/v1/environments/${environmentId}/connect`, { clientProofKeyThumbprint: "thumbprint", ...(owner ? { owner } : {}) });
  const status = (token: string, environmentId: string, orgId?: string) => call(token, "GET", `/v1/environments/${environmentId}/status${orgId ? `?org=${orgId}` : ""}`);
  // Where Slack sends the browser back after an install started with `state`.
  const slackCallback = async (state: string) => {
    const response = await relay.fetch(new Request(`${ISSUER}/v1/alerts/slack/callback?code=c1&state=${encodeURIComponent(state)}`));
    return { status: response.status, text: await response.text() };
  };
  return { relay, store, clerk, machines, tunnels, call, link, linkProof, environments, listed, connect, status, slackPosts, slackCallback };
}
