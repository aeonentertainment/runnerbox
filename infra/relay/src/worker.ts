import { clerkIdentity } from "./identity.ts";
import { clerkMemberships } from "./membership.ts";
import { clerkObjects } from "./clerkObjects.ts";
import { clerkSubscriptions } from "./clerkSubscriptions.ts";
import type { PlanCaps } from "./linkCaps.ts";
import { freeLinkCeiling } from "./freeLinkCeiling.ts";
import { planLinkLimits } from "./planLimits.ts";
import { plansUrl } from "./plansUrl.ts";
import type { CleanupMode } from "./reaper.ts";
import { createRelay } from "./relay.ts";
import { createStore, type D1Like } from "./store.ts";
import { cloudflareTunnels } from "./tunnels.ts";
import { type WebAppConfig, webAppOrigins } from "./webApp.ts";

// The Cloudflare Worker entry. Every account-specific value is a binding set at deploy time; see
// docs/connect-setup.md. Nothing here is specific to one deployment.
export type Env = {
  DB: D1Like;
  RELAY_ISSUER: string;
  RELAY_SIGNING_PRIVATE_KEY: string;
  RELAY_SIGNING_PUBLIC_KEY: string;
  CLERK_FRONTEND_API: string;
  CLERK_CLI_CLIENT_ID: string;
  CLERK_DESKTOP_CLIENT_ID: string;
  CLOUDFLARE_ACCOUNT_ID: string;
  CLOUDFLARE_ZONE_ID: string;
  CLOUDFLARE_API_TOKEN: string;
  TUNNEL_BASE_DOMAIN: string;
  // off (default), dry-run or enabled. See docs/connect-setup.md.
  RELAY_TUNNEL_CLEANUP_MODE?: string;
  // Alerts to Slack, all four or none. See docs/connect-setup.md.
  SLACK_CLIENT_ID?: string;
  SLACK_CLIENT_SECRET?: string;
  SLACK_SIGNING_SECRET?: string;
  ALERT_SEALING_KEY?: string;
  // The GitHub App, optional. The slug turns it on; the webhook secret adds events, and the client
  // ID with the private key adds bot passes. See docs/relay-github.md.
  GITHUB_APP_SLUG?: string;
  GITHUB_WEBHOOK_SECRET?: string;
  GITHUB_APP_CLIENT_ID?: string;
  GITHUB_APP_PRIVATE_KEY?: string;
  // The hosted web app, all three or none. See the relay's README.
  CLERK_PUBLISHABLE_KEY?: string;
  CLERK_WEB_JWT_TEMPLATE?: string;
  WEB_APP_ORIGINS?: string;
  // Clerk's secret key, which turns on organizations: the relay asks Clerk's Backend API which ones
  // a person belongs to. It has full control of the Clerk instance. See docs/connect-setup.md.
  CLERK_SECRET_KEY?: string;
  // The signing secret (`whsec_…`) of the Clerk webhook endpoint pointed at /v1/clerk/webhook. With
  // CLERK_SECRET_KEY, it turns the webhook on. See docs/connect-setup.md.
  CLERK_WEBHOOK_SECRET?: string;
  // Paid plans' link caps, `<user|org>:<plan slug>=<links>` separated by commas; needs
  // CLERK_SECRET_KEY. Unset: every owner has the free cap. See docs/connect-setup.md.
  PLAN_LINK_LIMITS?: string;
  // Links in all past which no new free link is made, a whole number above 0. Unset: no ceiling.
  // See docs/connect-setup.md.
  FREE_LINK_CEILING?: string;
  // The https page where plans are sold, named in /v1/config. Unset: none. See docs/connect-setup.md.
  PLANS_URL?: string;
};

// The part of the Worker's ExecutionContext the relay uses.
type Context = { waitUntil(task: Promise<unknown>): void };

// Wrangler stores PEM secrets with escaped newlines.
const pem = (value: string) => value.replace(/\\n/g, "\n");

const githubOf = (env: Env) =>
  env.GITHUB_APP_SLUG
    ? {
        slug: env.GITHUB_APP_SLUG,
        webhookSecret: env.GITHUB_WEBHOOK_SECRET || undefined,
        app: env.GITHUB_APP_CLIENT_ID && env.GITHUB_APP_PRIVATE_KEY ? { clientId: env.GITHUB_APP_CLIENT_ID, privateKey: pem(env.GITHUB_APP_PRIVATE_KEY) } : undefined,
      }
    : undefined;

const slackOf = (env: Env) =>
  env.SLACK_CLIENT_ID && env.SLACK_CLIENT_SECRET && env.SLACK_SIGNING_SECRET && env.ALERT_SEALING_KEY
    ? { clientId: env.SLACK_CLIENT_ID, clientSecret: env.SLACK_CLIENT_SECRET, signingSecret: env.SLACK_SIGNING_SECRET, sealingKey: env.ALERT_SEALING_KEY }
    : undefined;

const webAppOf = (env: Env): WebAppConfig | undefined => {
  const origins = webAppOrigins(env.WEB_APP_ORIGINS ?? "");
  return env.CLERK_PUBLISHABLE_KEY && env.CLERK_WEB_JWT_TEMPLATE && origins.length > 0
    ? { publishableKey: env.CLERK_PUBLISHABLE_KEY, jwtTemplate: env.CLERK_WEB_JWT_TEMPLATE, origins }
    : undefined;
};

// Throws on a malformed PLAN_LINK_LIMITS, or plans without the key to read them, so every request
// fails and says why rather than the relay quietly holding paid owners to the free cap.
const plansOf = (env: Env): PlanCaps | undefined => {
  const limits = planLinkLimits(env.PLAN_LINK_LIMITS);
  if (!limits) return undefined;
  if (!env.CLERK_SECRET_KEY) throw new Error("PLAN_LINK_LIMITS needs CLERK_SECRET_KEY: plans are read from Clerk Billing.");
  return { limits, subscriptions: clerkSubscriptions({ secretKey: env.CLERK_SECRET_KEY, fetch: (input, init) => fetch(input, init) }) };
};

const cleanupMode = (value: string | undefined): CleanupMode => (value === "dry-run" || value === "enabled" ? value : "off");

function relayFor(env: Env, context?: Context) {
  const now = () => Date.now();
  const webApp = webAppOf(env);
  // A browser token's `aud` must be the issuer exactly as `/v1/config` names it.
  const issuer = env.RELAY_ISSUER.replace(/\/+$/, "");
  return createRelay({
      config: {
        issuer: env.RELAY_ISSUER,
        signingPrivateKey: pem(env.RELAY_SIGNING_PRIVATE_KEY),
        signingPublicKey: pem(env.RELAY_SIGNING_PUBLIC_KEY),
        clerkFrontendApi: env.CLERK_FRONTEND_API,
        cliClientId: env.CLERK_CLI_CLIENT_ID,
        desktopClientId: env.CLERK_DESKTOP_CLIENT_ID,
        tunnelBaseDomain: env.TUNNEL_BASE_DOMAIN,
        requireHttps: true,
        cleanupMode: cleanupMode(env.RELAY_TUNNEL_CLEANUP_MODE),
      },
      slack: slackOf(env),
      github: githubOf(env),
      webApp,
      memberships: env.CLERK_SECRET_KEY ? clerkMemberships({ secretKey: env.CLERK_SECRET_KEY, fetch: (input, init) => fetch(input, init) }) : undefined,
      clerkWebhook:
        env.CLERK_SECRET_KEY && env.CLERK_WEBHOOK_SECRET
          ? { secret: env.CLERK_WEBHOOK_SECRET, clerk: clerkObjects({ secretKey: env.CLERK_SECRET_KEY, fetch: (input, init) => fetch(input, init) }) }
          : undefined,
      plans: plansOf(env),
      // Throws on a malformed value, as plansOf does, so the relay never runs with no ceiling by mistake.
      freeLinkCeiling: freeLinkCeiling(env.FREE_LINK_CEILING),
      // Throws on a value that isn't an https URL, as the two above do.
      plansUrl: plansUrl(env.PLANS_URL),
      // Counts only: nothing from the event, and not who it went to.
      background: (task) => context?.waitUntil(task.then((counts) => console.log(JSON.stringify({ githubEvent: counts })))),
      store: createStore(env.DB, now),
      identity: clerkIdentity({
        frontendApi: env.CLERK_FRONTEND_API,
        clientIds: [env.CLERK_CLI_CLIENT_ID, env.CLERK_DESKTOP_CLIENT_ID],
        browser: webApp ? { audience: issuer, origins: webApp.origins } : undefined,
      }),
      tunnels: cloudflareTunnels({ accountId: env.CLOUDFLARE_ACCOUNT_ID, zoneId: env.CLOUDFLARE_ZONE_ID, apiToken: env.CLOUDFLARE_API_TOKEN }),
      now,
      fetch: (input, init) => fetch(input, init),
    });
}

export default {
  fetch: (request: Request, env: Env, context: Context) => relayFor(env, context).fetch(request),
  // The cron trigger in wrangler.toml runs the idle-tunnel sweep; its counts go to the Worker's logs.
  async scheduled(_controller: unknown, env: Env) {
    console.log(JSON.stringify({ sweep: await relayFor(env).sweep() }));
  },
};
