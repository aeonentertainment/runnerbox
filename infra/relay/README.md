# Runnerbox Connect relay

The relay is the small service behind Runnerbox Connect: a Cloudflare Worker with a D1 database. A desktop app signs in to it once, and it hands that app a way into any environment the same account linked. It isn't in the path of app traffic. Once a client has a credential, it talks to the environment's own tunnel hostname directly.

Nothing in this repo deploys it. You deploy your own, by hand, as below. [docs/connect-setup.md](../../docs/connect-setup.md) is the walkthrough around it: domains, the Cloudflare token, Clerk, linking machines and connecting the app. [docs/threat-model.md](../../docs/threat-model.md#runnerbox-connect) has every control and its status.

## What it owns

- Who a user is. It accepts only Clerk-signed JWT access tokens issued to its own two OAuth clients, the CLI and the desktop app. If you run the hosted web app, it also accepts that app's Clerk session tokens, on the routes the app calls only.
- Which organizations a person belongs to, if you give it Clerk's secret key. It asks Clerk's Backend API on every request that names an organization, and on every list. See [organizations](#organizations-optional).
- Links. Each link is one owner and one environment, pinned to the environment's Ed25519 key, kept in D1. An owner is a person or an organization, and holds at most 3, unless the operator sets its cap or a paid plan in Clerk Billing raises it. The operator can also stop new free links once the relay holds a number in all. See [link limits](../../docs/connect-setup.md#link-limits).
- Tunnels. For each link it creates one Cloudflare Tunnel and one proxied DNS record, `rbx-<16 hex>.<TUNNEL_BASE_DOMAIN>`, routed only to a loopback port on that machine. It hands the connector token to the machine, once.
- Connecting. When an app connects, the relay signs a mint request, the environment answers with a one-time credential bound to the app's key, and the relay checks the environment's signature before passing it on. It never holds an environment session.
- Idle tunnels. A cron trigger every five minutes can delete tunnels whose machine has gone away, if you turn it on. Each run also logs how many links the relay holds.
- Alerts to Slack, if you set them up. It keeps each owner's channel webhook sealed and posts the alerts a linked machine sends.

It doesn't proxy app traffic, read job history, or hold any credential for an environment.

## Code map

- [`src/worker.ts`](src/worker.ts): the Worker entry. Reads the bindings and builds the relay. Nothing in it is specific to one deployment.
- [`src/relay.ts`](src/relay.ts): every HTTP route (`/v1/config`, owners, linking, link usage, unlinking, recovery, connect, status) and the checks each one makes.
- [`src/identity.ts`](src/identity.ts): checks Clerk access tokens against the instance's JWKS.
- [`src/membership.ts`](src/membership.ts) and [`src/ownerAccess.ts`](src/ownerAccess.ts): asks Clerk's Backend API for a person's organizations, and decides whose machines a request may act on, as what. [`src/mintGrant.ts`](src/mintGrant.ts): checks what a machine says it granted.
- [`src/browserRoutes.ts`](src/browserRoutes.ts) and [`src/webApp.ts`](src/webApp.ts): the routes the hosted web app may call, and its settings. [`src/cors.ts`](src/cors.ts): the CORS headers on those routes.
- [`src/tunnels.ts`](src/tunnels.ts): the Cloudflare API calls for tunnels and DNS records. [`src/provisioning.ts`](src/provisioning.ts): making a link's tunnel and DNS record, and deleting them if an unlink took the link meanwhile. [`src/teardown.ts`](src/teardown.ts): deleting them on unlink, and the sweep's retries.
- [`src/reaper.ts`](src/reaper.ts): the idle-tunnel sweep.
- [`src/alerts.ts`](src/alerts.ts) and [`src/sealed.ts`](src/sealed.ts): the Slack routes, and the AES-GCM sealing of what they store.
- [`src/linkCaps.ts`](src/linkCaps.ts): how many links an owner may hold, for a link and for showing it. [`src/planLimits.ts`](src/planLimits.ts) reads `PLAN_LINK_LIMITS`, [`src/plansUrl.ts`](src/plansUrl.ts) reads `PLANS_URL`, [`src/freeLinkCeiling.ts`](src/freeLinkCeiling.ts) reads `FREE_LINK_CEILING` and reports the total to the sweep, and [`src/clerkSubscriptions.ts`](src/clerkSubscriptions.ts) asks Clerk Billing which plans an owner holds.
- [`src/clerkWebhook.ts`](src/clerkWebhook.ts), [`src/svixSignature.ts`](src/svixSignature.ts) and [`src/clerkObjects.ts`](src/clerkObjects.ts): Clerk's webhook, its Svix signature, and asking Clerk whether an organization or person is gone. [`src/removedLink.ts`](src/removedLink.ts): the 410 a machine gets after its link was removed without it.
- [`src/store.ts`](src/store.ts): every D1 query. [`migrations/`](migrations) holds the schema; keep a schema change and its migration together.
- [`src/testing/`](src/testing): fakes for Clerk (sign-ins and the Backend API), Cloudflare and linked machines, D1 on `node:sqlite` with the real migrations, and a D1 that holds concurrent links' statements so their races show.

What crosses the wire between relay, server and clients is in [`packages/contracts/src/connect.ts`](../../packages/contracts/src/connect.ts). Signed proofs, DPoP, the OAuth sign-in and the client the server and app use to call the relay are in [`packages/connect`](../../packages/connect). The server's side of a link is in [`apps/server/src/cloud`](../../apps/server/src/cloud).

## Working locally

There's no local relay to run against. The tests run the relay's real fetch handler and SQL, with Clerk and Cloudflare faked, and [`src/connect.test.ts`](src/connect.test.ts) runs the whole exchange against a real runnerbox server on loopback. From the repository root:

```bash
pnpm install
pnpm --filter @runnerbox/relay test
pnpm --filter @runnerbox/relay typecheck
```

Before a pull request, run `pnpm typecheck` and `pnpm test` from the root, which cover the whole workspace.

## Deploying by hand

You need the values from [connect-setup.md](../../docs/connect-setup.md) steps 1 to 3 first: your two zones, the Cloudflare API token, and the two Clerk OAuth clients. Run everything here from `infra/relay`.

### Tools

- **wrangler.** It needn't be installed. Run it pinned through the package runner, for example `pnpm dlx wrangler@<version> deploy`. The commands below say `wrangler`; an alias saves typing:

  ```bash
  alias wrangler='pnpm dlx wrangler@<version>'
  wrangler login
  ```

- **OpenSSL 3 or newer.** macOS's built-in `openssl` is LibreSSL, which can't make Ed25519 keys and fails with "Algorithm ed25519 not found". Check with `openssl version`. On a Mac, install Homebrew's and call it by path:

  ```bash
  brew install openssl@3
  alias openssl3="$(brew --prefix openssl@3)/bin/openssl"
  ```

  The commands below say `openssl3`. On Linux, the system `openssl` is usually 3 already.

### 1. wrangler.toml

```bash
cp wrangler.example.toml wrangler.toml     # gitignored
```

Fill it in:

- Add `account_id = "<account id>"` at the top. With more than one account on your Cloudflare login, wrangler can't pick one without a prompt, and fails when it can't ask.
- `routes`: your relay hostname, `relay.example.com`. The zone that holds it must be in the same account as the Worker.
- `[vars]`: see the table below. `CLOUDFLARE_ZONE_ID` and `TUNNEL_BASE_DOMAIN` are the tunnel zone's, which is `example.net` if you followed connect-setup's two zones, not the relay's.

| Value | Where | What |
| --- | --- | --- |
| `account_id` | top of `wrangler.toml` | The account wrangler deploys to. |
| `RELAY_ISSUER` | `[vars]` | The relay's own URL, `https://relay.example.com`, exactly as clients will type it. |
| `CLERK_FRONTEND_API` | `[vars]` | The Clerk production instance's Frontend API host, such as `clerk.example.com`. |
| `CLERK_CLI_CLIENT_ID`, `CLERK_DESKTOP_CLIENT_ID` | `[vars]` | The two OAuth applications' client IDs. Not secret: clients read them from `/v1/config`. |
| `CLOUDFLARE_ACCOUNT_ID` | `[vars]` | The account tunnels are created in. The tunnel zone must be in it. |
| `CLOUDFLARE_ZONE_ID` | `[vars]` | The tunnel zone's ID. DNS records for tunnels go here. |
| `TUNNEL_BASE_DOMAIN` | `[vars]` | The tunnel zone's name, `example.net`. Hostnames are `rbx-<16 hex>.example.net`. |
| `RELAY_TUNNEL_CLEANUP_MODE` | `[vars]` | `off`, `dry-run` or `enabled`. See [reclaiming idle tunnels](../../docs/connect-setup.md#reclaiming-idle-tunnels). |
| `RELAY_SIGNING_PRIVATE_KEY` | `wrangler secret put` | Secret. Signs every request the relay sends an environment. |
| `RELAY_SIGNING_PUBLIC_KEY` | `wrangler secret put` (or `[vars]`) | Not secret, but kept with its pair. |
| `CLOUDFLARE_API_TOKEN` | `wrangler secret put` | Secret. The token from connect-setup step 2. |
| `SLACK_CLIENT_ID` | `[vars]` | Optional, with the three Slack secrets below. |
| `SLACK_CLIENT_SECRET`, `SLACK_SIGNING_SECRET`, `ALERT_SEALING_KEY` | `wrangler secret put` | Optional. Secret. |
| `CLERK_PUBLISHABLE_KEY` | `[vars]` | Optional, for the [hosted web app](#hosted-web-app-optional), with the next two. The Clerk instance's publishable key. Not secret: the page reads it from `/v1/config`. |
| `CLERK_WEB_JWT_TEMPLATE` | `[vars]` | Optional. The name of the Clerk JWT template the page gets its token from. |
| `WEB_APP_ORIGINS` | `[vars]` | Optional. The web app's exact origins, such as `https://app.example.com`, separated by commas. |
| `CLERK_SECRET_KEY` | `wrangler secret put` | Optional, for [organizations](#organizations-optional). Secret, with full control of the Clerk instance. |
| `PLAN_LINK_LIMITS` | `[vars]` | Optional, with `CLERK_SECRET_KEY`. Links per paid plan, as `user:<plan slug>=10,org:<plan slug>=25`. See [link limits](../../docs/connect-setup.md#link-limits). |
| `FREE_LINK_CEILING` | `[vars]` | Optional. Links in all past which no new free link is made. See [link limits](../../docs/connect-setup.md#a-ceiling-on-free-links-optional). |
| `PLANS_URL` | `[vars]` | Optional. The https page where plans are sold, which `/v1/config` names. See [paid plans](../../docs/connect-setup.md#paid-plans-optional). |
| `CLERK_WEBHOOK_SECRET` | `wrangler secret put` | Optional, with `CLERK_SECRET_KEY`. Secret. The signing secret (`whsec_…`) of the Clerk webhook endpoint at `/v1/clerk/webhook`. |

### 2. D1 database

```bash
wrangler d1 create runnerbox-relay           # copy its database_id into wrangler.toml
wrangler d1 migrations apply runnerbox-relay --remote
```

### 3. Signing key and secrets

The relay signs every request it sends an environment with an Ed25519 key. Keep the private half as secret as the runner token: with it, anyone can have a linked environment mint Connect sessions: read-only on a machine older than organizations, and an admin's, which also changes review settings, on one that knows them.

```bash
openssl3 genpkey -algorithm ed25519 -out relay-signing.pem
openssl3 pkey -in relay-signing.pem -pubout -out relay-signing.pub.pem
wrangler secret put RELAY_SIGNING_PRIVATE_KEY < relay-signing.pem
wrangler secret put RELAY_SIGNING_PUBLIC_KEY < relay-signing.pub.pem
wrangler secret put CLOUDFLARE_API_TOKEN      # paste the token from connect-setup step 2
rm relay-signing.pem                          # or keep it offline; the Worker has it
```

The first `wrangler secret put` before any deploy creates the Worker with no code in it. That's expected; the deploy fills it in.

### 4. Deploy

```bash
wrangler deploy
```

With `custom_domain = true` on the route, the deploy adds the relay hostname's DNS record and certificate itself, since the zone is in the same account. Don't create that record by hand.

On a brand-new Cloudflare account, the deploy can upload the Worker and then fail to set the cron trigger with error 10063. The account has no workers.dev subdomain yet. Open Workers & Pages once in the dashboard, which registers one, then run `wrangler deploy` again.

### 5. Check it

```bash
curl https://relay.example.com/v1/config
```

It prints `relayIssuer`, `clerkFrontendApi`, `cliClientId` and `desktopClientId`, with your values.

If `curl` says it can't resolve the host just after the first deploy, your machine may have looked the name up before the record existed. Resolvers can cache that "no such host" for up to half an hour. Ask another resolver, or pin the address:

```bash
dig +short relay.example.com @1.1.1.1
curl --resolve relay.example.com:443:<address from dig> https://relay.example.com/v1/config
```

### Updating

Pull, then from `infra/relay`:

```bash
wrangler d1 migrations apply runnerbox-relay --remote    # only applies what's new
wrangler deploy
```

Run the two back to back. A migration that renames a column, such as `0005_owners.sql`, breaks the running Worker's queries until the deploy. In between, requests that touch links, tunnels, subscriptions or alerts get 500 `internal_error` and the idle-tunnel sweep logs a failure. Their queries fail outright, so nothing is left half-written; clients retry after the deploy, and a link asks for a new challenge.

A `[vars]` change, such as `RELAY_TUNNEL_CLEANUP_MODE`, takes effect only on the next `wrangler deploy`. A new secret takes effect when it's set.

### Alerts to Slack (optional)

Alerts reach Slack only for users signed in to the relay. One Slack app, yours, does every install. The relay keeps each user's channel webhook sealed with `ALERT_SEALING_KEY`, and runnerbox servers ask the relay to post. Without these values the Slack routes answer 404 and alerts stay in the app. Slack alerts are tested locally against a stand-in Slack and haven't been deployed yet.

1. At api.slack.com/apps, create an app from this manifest, with your relay's address:

   ```yaml
   display_information:
     name: RunnerBox
   oauth_config:
     redirect_urls:
       - https://relay.example.com/v1/alerts/slack/callback
     scopes:
       bot:
         - incoming-webhook
   settings:
     event_subscriptions:
       request_url: https://relay.example.com/v1/alerts/slack/events
       bot_events:
         - app_uninstalled
         - tokens_revoked
   ```

2. Set its values, then deploy again:

   ```bash
   # in wrangler.toml [vars]: SLACK_CLIENT_ID = "<Client ID from Basic Information>"
   wrangler secret put SLACK_CLIENT_SECRET    # Client Secret
   wrangler secret put SLACK_SIGNING_SECRET   # Signing Secret
   openssl3 rand -base64 32 | wrangler secret put ALERT_SEALING_KEY
   wrangler deploy
   ```

   Changing `ALERT_SEALING_KEY` later makes every stored webhook unreadable, so users would connect Slack again.

3. Slack checks the events URL with a signed challenge, which the relay can only answer once it has these values. If Slack said the URL didn't verify when you created the app, open Event Subscriptions in the Slack app after this deploy and retry.

4. To let other workspaces install it, turn on public distribution under Manage Distribution.

### Hosted web app (optional)

The hosted web app is the same UI served from a public origin, such as `https://app.example.com`. A person signs in with Clerk in the page, and the page sends the relay a Clerk session token made from a JWT template. Without these values the relay accepts only the CLI and desktop sign-ins, and `/v1/config` names no web sign-in.

1. In the Clerk dashboard, under JWT templates, create a template. Its claims are the relay's issuer as the audience, exactly as `RELAY_ISSUER` names it, with no trailing slash:

   ```json
   { "aud": "https://relay.example.com" }
   ```

   Keep the default lifetime of 60 seconds. The relay refuses a browser token that lasts more than 5 minutes, so a longer template won't work.

2. Set the three values, then deploy again:

   ```toml
   # in wrangler.toml [vars]
   CLERK_PUBLISHABLE_KEY = "<the instance's publishable key>"
   CLERK_WEB_JWT_TEMPLATE = "<the template's name>"
   WEB_APP_ORIGINS = "https://app.example.com"
   ```

The relay then accepts a token only if Clerk signed it, its `aud` is the relay's issuer, its `azp` is one of `WEB_APP_ORIGINS`, it lasts at most 5 minutes and its session is active. Clerk sets `azp` to the origin of the page that asked for the token. That token works only on the routes the app calls: `/v1/owners`, `/v1/environments`, `/v1/link-usage`, connecting, status, reading alert destinations and disconnecting Slack. Link challenges, linking and starting a Slack install refuse it with 403. Connecting Slack stays in the desktop app and CLI: an install's `state` names the person but not the browser that finishes it, so a script on the web origin could finish one in another workspace. Bringing it to the web needs a relay-side page where the person confirms the install. The routes a machine or Slack calls read no Clerk token at all; they need the machine's signature or Slack's.

`WEB_APP_ORIGINS` takes `https` origins, and `http` only on `localhost`, `127.0.0.1` or `[::1]`, for a dev server.

The same routes, plus `/v1/config`, answer the page's origin with CORS: an exact match on `WEB_APP_ORIGINS`, never with credentials. No other route sends CORS headers.

### Organizations (optional)

With Clerk's secret key, a person can link a machine to an organization they're an admin of, and every member reaches it: members read, admins also change review settings. Without the key, every link is a person's own and any request that names an organization gets 403 `organizations_not_configured`.

```bash
wrangler secret put CLERK_SECRET_KEY    # the production instance's sk_live_ key
```

[connect-setup.md](../../docs/connect-setup.md#organizations-optional) covers turning Organizations on in Clerk and what holding this key means. In short:

- The relay asks `GET /v1/users/{id}/organization_memberships` on every list, owners list, and link challenge, link, connect, status or Slack call that names an organization, and when an organization's Slack install finishes. It keeps no copy, and never reads organization claims in a token. If Clerk can't answer, the request gets 503 `membership_unavailable`. A person's own machines never ask Clerk, so they keep working, and `GET /v1/environments` then lists them alone with a `runnerbox-organizations: unavailable` header. A person in more than 1,000 organizations gets the 503 rather than some of them.
- Clerk's `org:admin` role is an admin here; every other role is a member, including a custom role meant for less. Only admins link a machine to an organization or change its Slack destination.
- Each person gets 120 lookups a minute, and the relay 300 every 10 seconds, under the 1,000 Clerk allows a production instance in that time. Past either, the same 503.
- Connecting asks the machine for the member, the organization and the role, and the relay refuses an answer that grants more than that role allows. Health checks name the organization, which the machine is linked to.
- Clients name an organization in the body of a link challenge, connect or removing a link, and as `?org=<id>` on status and the Slack routes.
- An admin removes an organization's machine without the machine with `POST /v1/environments/{id}/unlink`. The relay frees the link, its subscriptions, tunnel, DNS record and slot, and keeps the machine's pinned key and the time for 90 days in `removed_links`, the newest 16 per owner. If Cloudflare fails to delete the tunnel or DNS record, the request still succeeds and the scheduled run retries it with a backoff; asking again succeeds too, and asks Cloudflare only when a retry is due. Linking the machine again waits for that teardown, with 409 `teardown_pending`. Each failure is logged as `teardownDeferred` with the owner's and environment's IDs, the hostname and the tunnel's name; if Cloudflare refuses for good, [connect-setup.md](../../docs/connect-setup.md#troubleshooting) has the fix. A request the machine signs for that link, to recovery, replace, notify or unlink, then gets 410 `{"error": "link_removed", "unlinkedAt": "…"}`, and the machine stops. A proof under any other key gets the usual 403, so the answer reveals nothing to anyone else. Linking the same owner and environment again deletes the record.
- A member removed in Clerk is refused from their next request. Sessions they already hold last until they expire, up to an hour, unless Clerk's webhook is set up.

With `CLERK_WEBHOOK_SECRET` too, Clerk's webhook at `/v1/clerk/webhook` sends each of an organization's machines a signed revoke when a member is removed or their role changes, and unlinks an organization's or person's machines and drops their Slack destination once Clerk's Backend API says they're deleted. [connect-setup.md](../../docs/connect-setup.md#clerks-webhook) has the endpoint and events.

```bash
wrangler secret put CLERK_WEBHOOK_SECRET    # the endpoint's whsec_ signing secret
```
