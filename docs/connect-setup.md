# Runnerbox Connect setup

Connect is optional. The desktop app pairs with a server by address or over SSH, and the hosted web app by an HTTPS address ([web-setup.md](web-setup.md)), with no Runnerbox Connect account and no relay. Connect adds reaching an environment on another machine through a managed Cloudflare tunnel, after one sign-in, with nothing to open on that machine's network; organizations; Slack alerts; GitHub events, so a pool hears of a queued job in a second or two ([relay-github.md](relay-github.md)); and bot passes, so reviews post as the GitHub App rather than under the owner's name. It has three parts:

- **The relay** (`infra/relay`), a Cloudflare Worker you deploy once. It checks who you are with Clerk, keeps which environments you linked in D1, creates one tunnel and hostname per linked environment, and asks an environment for a one-time credential when your app connects. It never holds a session to an environment and never carries app traffic. [infra/relay/README.md](../infra/relay/README.md) has what it owns, its code and how to deploy it.
- **The server** (`runnerbox serve`, linked with `runnerbox link`) on each machine, which links it and runs `cloudflared`.
- **The desktop app**, which signs in and connects over the tunnel, and the hosted web app deployed with this relay, which signs in with Clerk in the page ([web-setup.md](web-setup.md)).

Nothing in this repo deploys anything. These are the steps to do by hand, in the order that works. Every value below that looks like `example.com`, `example.net` or `<...>` is a placeholder for your own.

## What you need

- A Cloudflare account, and two domains on it (step 1).
- A Clerk account, with a production instance on one of your domains (step 3).
- On the machine you deploy from: Node and pnpm (to run `wrangler` through `pnpm dlx`), OpenSSL 3 or newer, and `curl`. The [relay README](../infra/relay/README.md#tools) has the details, including why macOS's own `openssl` won't do.

## 1. Domains

Use two zones:

- **The relay zone**, such as `example.com`. The relay lives at `relay.example.com`, beside whatever else the domain holds, such as Clerk's records (`clerk.example.com`) and your site.
- **The tunnel zone**, such as `example.net`, a domain of its own that holds nothing but tunnel hostnames. Each linked environment gets `rbx-<16 hex>.example.net`.

The relay's Cloudflare token can edit DNS. With two zones, it can edit DNS only in the tunnel zone, so a bug or a leaked token can never touch the relay's own hostname, Clerk's records or anything else on your main domain. This is how T3 Code's relay is set up too.

One zone still works: set the tunnel base domain to the zone itself (`example.com`) and give the token DNS edit on it. What you give up is that separation: the token can then change or delete every record in that zone, including the relay's and Clerk's.

Use a zone, not a subdomain. `tunnels.example.com` isn't its own zone on most Cloudflare plans, so the token would need the whole of `example.com`, and the hostnames would be two levels deep (`rbx-….tunnels.example.com`). Cloudflare's free Universal SSL covers one level only, so those would need Advanced Certificate Manager, which is paid.

Both zones must be in the Cloudflare account the relay deploys to. Tunnels are created in the account named by `CLOUDFLARE_ACCOUNT_ID`, and their DNS records go in the tunnel zone. The relay zone has to be in the same account for `wrangler deploy` to add the relay's hostname itself.

Pick a plain tunnel domain. Clients connect straight to the tunnel hostnames, and corporate DNS filters often block whole generic TLDs with a poor reputation. A `.com` or `.net` you don't mind dedicating is the safe choice.

### Moving an existing domain to Cloudflare

If a domain's DNS is somewhere else today:

1. Check that DNSSEC is off at the registrar before you switch nameservers. A DS record that still points at the old provider's keys makes the whole domain fail to resolve.
2. Don't use the quick scan when the domain's records are proxied elsewhere. The scan copies the proxy's addresses in as A and AAAA records, and those hostnames then fail with "DNS points to prohibited IP" (error 1000). Export a zone file from the old provider instead, and import it under DNS, Records, Import and Export, with "Proxy imported DNS records" turned off.
3. Keep records for Clerk and other hosted services DNS only (grey cloud). Clerk expects its records unproxied, and so do most services that issue their own certificates.
4. Switch the nameservers at the registrar to the two Cloudflare gives you, and wait for the zone to show as active.

## 2. Cloudflare API token

The relay needs one token that can do exactly two things: manage tunnels in your account, and edit DNS records in the tunnel zone. Create it either under Manage Account, Account API Tokens (owned by the account) or under My Profile, API Tokens (owned by you). Start from a custom token and give it two policies:

1. **Account scope, your account:** the tunnel permission, set to Edit. The dashboard may list it as "Argo Tunnel (Legacy)", with a description that mentions Cloudflare Tunnels. Once ticked, the summary shows it as "Cloudflare Tunnel Write".
2. **Zone scope, the tunnel zone only:** "DNS", set to Edit. This zone-level DNS permission appears only once the policy's scope is a specific zone, which is why it needs its own policy. "Account DNS Settings" is a different permission and won't work.

Nothing else. With one zone (step 1), the second policy names that zone.

Check the token before you store it. These only read:

```bash
read -rs CF_TOKEN && export CF_TOKEN     # paste the token, then Enter
ACCOUNT=<account id>
TUNNEL_ZONE=<tunnel zone id>
OTHER_ZONE=<relay zone id>
cf() { curl -s -o /dev/null -w '%{http_code}\n' -H "Authorization: Bearer $CF_TOKEN" "https://api.cloudflare.com/client/v4$1"; }

# Is it active? An account-owned token verifies here:
curl -s -H "Authorization: Bearer $CF_TOKEN" "https://api.cloudflare.com/client/v4/accounts/$ACCOUNT/tokens/verify"; echo
# ...and a user token here:
curl -s -H "Authorization: Bearer $CF_TOKEN" "https://api.cloudflare.com/client/v4/user/tokens/verify"; echo

cf "/accounts/$ACCOUNT/cfd_tunnel?per_page=1"      # 200: can list tunnels
cf "/zones/$TUNNEL_ZONE/dns_records?per_page=1"    # 200: can list DNS in the tunnel zone
cf "/zones/$OTHER_ZONE/dns_records?per_page=1"     # anything but 200: refused on other zones
```

The verify call that matches your token's kind prints `"status":"active"`. If the last check answers 200, the token can reach more zones than it should; narrow the zone policy.

The token goes only into the relay's secrets, in step 4. Run `unset CF_TOKEN` when you're done.

## 3. Clerk

There's no "relay" object in Clerk. The relay is a client of an ordinary Clerk application, and signs people in through two OAuth applications you create in it.

### The instance

Use the application's **production** instance. A development instance works for a quick test, but its Frontend API is on a Clerk-owned host rather than yours, its sign-in pages carry a development banner, it caps how many users it holds, and it isn't meant for real accounts. Setting up production means adding Clerk's DNS records to your main domain, the relay zone in step 1, as DNS only. Its Frontend API host, such as `clerk.example.com`, is `CLERK_FRONTEND_API`.

### Instance OAuth settings

Two settings apply to every OAuth application on the instance:

- **Access tokens as JWTs** must be on. The relay accepts only Clerk-signed JWTs naming one of its two clients in `client_id`, and refuses opaque tokens, since a public client can't ask Clerk which client an opaque token belongs to. New instances issue JWTs by default; older ones may still issue opaque tokens.
- **PKCE required** should be on. Both clients always use PKCE.

They're on the dashboard's OAuth applications page, under Configure. To read them without the dashboard, use Clerk's CLI, targeting production explicitly:

```bash
pnpm dlx clerk@<version> api /instance/oauth_application_settings --app <app id> --instance prod
```

`oauth_jwt_access_tokens` and `pkce_required` should both be `true`.

### The two OAuth applications

Create two, a **CLI** app and a **Desktop** app, with these settings:

| Setting | CLI | Desktop |
| --- | --- | --- |
| Client type | Public | Public |
| PKCE required | On | On |
| Redirect URI | `http://127.0.0.1/callback` | `http://127.0.0.1/callback` |
| Scopes | `openid profile email offline_access` | `openid profile email offline_access` |
| Consent screen | On | On |
| Device authorization grant | On | Off |

The CLI app's client ID is `CLERK_CLI_CLIENT_ID`, the desktop app's is `CLERK_DESKTOP_CLIENT_ID`. `runnerbox link --device` uses the device authorization grant on machines you reach over SSH. If the dashboard doesn't offer it, ask Clerk to turn it on for your account.

Both sign-ins listen on a random loopback port, and redirect to `http://127.0.0.1:<port>/callback`. They rely on Clerk accepting any port on a loopback redirect, as RFC 8252 asks. Confirm that on a real sign-in (step 6) before relying on it: if Clerk insists on an exact port, the sign-in fails at Clerk's redirect.

To create them without the dashboard, use Clerk's CLI. Write each body to a file:

```json
{
  "name": "Runnerbox CLI",
  "redirect_uris": ["http://127.0.0.1/callback"],
  "scopes": "openid profile email offline_access",
  "public": true,
  "pkce_required": true,
  "consent_screen_enabled": true,
  "device_authorization_grant_enabled": true
}
```

For the desktop app, change `name` to `Runnerbox Desktop` and `device_authorization_grant_enabled` to `false`. Preview the request, then send it, against the production instance:

```bash
pnpm dlx clerk@<version> api /oauth_applications --app <app id> --instance prod --file cli-app.json --dry-run
pnpm dlx clerk@<version> api /oauth_applications --app <app id> --instance prod --file cli-app.json
```

The answer holds `client_id`. It also holds a `client_secret`, even for a public client. Nothing uses it, so don't keep it.

### Who can sign up

Every link creates a tunnel and a DNS record in your Cloudflare account. The relay caps an account at 3 links, and each organization at 3 more if you turn them on ([Organizations](#organizations-optional)), unless you or a paid plan raise it ([Link limits](#link-limits)). With open sign-ups, anyone who finds your Clerk sign-in can create an account and up to 3 tunnels and DNS records with it, as many times as they make accounts, until the relay holds as many links as a [ceiling on free links](#a-ceiling-on-free-links-optional) allows, if you set one. The relay doesn't rate limit sign-ups. What it does limit: new links (20 a day per owner, since each one costs Cloudflare API calls, and 10 failed ones in 10 minutes), membership lookups (120 a minute per person, 300 every 10 seconds for the whole relay, shared with plan lookups at 10 a minute per owner), bot passes (30 a minute per owner, 10 per repository), GitHub event subscriptions (10 a minute per machine), GitHub webhook events, and alerts (30 an hour per owner).

So decide who can link at all, and restrict sign-ups in Clerk to match: an allowlist of addresses or domains, or invitations only (Restricted mode). For a relay only you and your team use, that's the right default. To check what's set, read the instance's public environment from its Frontend API:

```bash
curl -s https://clerk.example.com/v1/environment | jq '.user_settings.sign_up.mode, .user_settings.restrictions.allowlist.enabled'
```

`"public"` means anyone can sign up. `"restricted"` means invitations only. An allowlist that's on limits sign-ups to the addresses on it.

## 4. Deploy the relay

Follow [Deploying by hand](../infra/relay/README.md#deploying-by-hand) in the relay README. With two zones, the values from the steps above go in like this:

| Value | From |
| --- | --- |
| `routes` pattern, `RELAY_ISSUER` | `relay.example.com`, `https://relay.example.com` (step 1) |
| `account_id`, `CLOUDFLARE_ACCOUNT_ID` | the account both zones are in |
| `CLOUDFLARE_ZONE_ID`, `TUNNEL_BASE_DOMAIN` | the tunnel zone's ID, `example.net` |
| `CLOUDFLARE_API_TOKEN` | the token (step 2) |
| `CLERK_FRONTEND_API`, `CLERK_CLI_CLIENT_ID`, `CLERK_DESKTOP_CLIENT_ID` | Clerk (step 3) |

`wrangler.example.toml` uses `example.net` for the tunnel base domain, a zone apart from the relay's `example.com`; replace it with your tunnel zone.

Alerts to Slack are optional, and set up at the same time; see [the relay README](../infra/relay/README.md#alerts-to-slack-optional).

## 5. Verify the relay

```bash
curl https://relay.example.com/v1/config
```

It should print your relay URL, Clerk host and both client IDs. If `curl` can't resolve the host right after the first deploy, your machine may have cached "no such host" from a lookup before the record existed, for up to half an hour. Try another resolver or `curl --resolve`, as [the relay README](../infra/relay/README.md#5-check-it) shows.

## 6. Link a machine

On each machine running `runnerbox serve`:

1. Install `cloudflared` 2026.10.4 (the tested release; 2025.6.1 is the oldest accepted) from Cloudflare's releases, on `PATH` or at `RUNNERBOX_CLOUDFLARED_PATH`. runnerbox doesn't download it for you.
2. `node runnerbox.js link --relay https://relay.example.com` opens a browser to sign in. Over SSH, add `--device` and approve the code from any browser.
3. Restart `serve`. It opens a second loopback listener for the tunnel alone (by default on its own port plus one; `link --tunnel-port` chooses another), and starts `cloudflared`, pointed only at that listener. Through the tunnel, only Connect works: CLI pairing codes, app sessions and MCP tokens are refused there, and keep working on loopback and over SSH.

A link stays pinned to the key the machine linked with (`.server/environment-key.json` under its state directory). If that key is lost, the machine can't unlink or relink until you delete its row: `wrangler d1 execute runnerbox-relay --remote --command "DELETE FROM links WHERE environment_id = '<id>'"`.

An account can link at most 3 machines, unless you raise its cap ([Link limits](#link-limits)). A fourth is refused with `link_limit_reached`, naming the cap, until one of the others is unlinked. `runnerbox link` says so in a line with the cap and the `runnerbox unlink` that frees one, and, when you set `PLANS_URL`, where plans that raise it are sold. Linking a machine the account already holds never counts. An account, or an organization, can also link at most 20 times a day, linking the same machine again included; past that, `link` gets `link_rate_limited` until the next day (UTC). Only links that got their tunnel count. Links that failed at Cloudflare have their own limit, 10 in 10 minutes, past which `link` gets `link_failures_limited`. A link gets `provisioning_interrupted` when, while the relay was still setting up its tunnel, the machine was unlinked or another link of the same machine started; the relay deletes what it made for the first, so link again.

`node runnerbox.js link-status` shows the link, and `node runnerbox.js unlink` removes it and its tunnel. Unlinking needs no sign-in. A running `serve` notices a link made, removed or replaced from another shell within a few seconds and ends the Connect sessions it no longer admits; restart it to start the tunnel for a new link.

If the relay removed the link without the machine, the machine finds out on its next signed call to the relay, then stops the tunnel and every Connect session and keeps its link files. `link-status` says when the relay removed it; `unlink` clears the files and `link` links again.

## 7. Connect from the desktop app

In Settings, Environments, under Runnerbox Connect, enter the relay URL and sign in. (An app with no environment saved yet offers the same on its first page.) Releases built with the repository secret `RUNNERBOX_RELAY_URL` set to your relay's address, as `https://relay.example.com`, sign in to that relay with one press and show its host beside Sign in, and "Use another relay" opens the field. It's a secret only to keep the host name out of the public release log: the app itself carries it. Unset, as on a fork, the app asks for the relay ([release.md](release.md#its-relay)). Linked environments are listed; Add saves one. A session made through Connect reads history and runner state. An organization admin's, or yours on your own link, can also change review settings and memory for repositories in the GitHub accounts the machine's owner approved, unless the machine was linked with `--members-only`. Nothing else, so no session through Connect creates pairing codes. To manage access, pair over loopback or SSH.

To reach your machines from a browser as well, host the web app: [web-setup.md](web-setup.md) has the steps.

## Organizations (optional)

A machine can belong to a Clerk organization instead of one person. An admin of the organization links it, and every member reaches it: members read, and admins also change review settings. Each organization holds its own 3 links, apart from each member's own. A relay without the step below keeps every link a person's own.

The relay reads membership from Clerk's Backend API on every request that needs it, never from a token's claims, and keeps no copy. Removing someone from the organization in Clerk refuses their next request. Sessions they opened before that last until they expire, up to an hour, unless the relay takes [Clerk's webhook](#clerks-webhook), which tells the organization's machines to end them.

An admin can remove one of the organization's machines without the machine, for one whose admin left or that's gone: `POST /v1/environments/{id}/unlink` with `{"owner": {"kind": "org", "id": "<org id>"}}`. The relay frees the link, its tunnel, its DNS record and its slot. The machine finds out on its next call to the relay, at the latest when its connector loses the deleted tunnel and it asks for a new one: the relay answers 410 `link_removed`, and a `serve` that knows this answer stops Connect and tells its owner. The relay remembers a removed link for 90 days; a machine off for longer just sees its calls refused. A person removes their own machine the same way, without `owner`. Clerk deleting an organization or a person through the [webhook](#clerks-webhook) removes their machines the same way.

### Turn on Organizations, keeping personal accounts

In the Clerk dashboard, under Organizations, turn them on. Clerk can turn on **Membership required** (`force_organization_selection`) with them, which makes everyone pick an organization at sign-in and breaks personal links. Turn it off. To check without the dashboard:

```bash
pnpm dlx clerk@<version> api /instance/organization_settings --app <app id> --instance prod | jq '.enabled, .force_organization_selection, .creator_role'
```

It should print `true`, `false` and `"org:admin"`. Only Clerk's two default roles mean anything to the relay: `org:admin` is an admin, and every other role is a member, including a custom role you meant for less. A member reads history and runners, so don't give a role to anyone who shouldn't. Custom roles aren't needed, and on Clerk's paid plans only.

### The secret key

```bash
wrangler secret put CLERK_SECRET_KEY    # from infra/relay: the production instance's sk_live_ key
wrangler deploy
```

Clerk has no narrower key, so this one has full control of the instance. Whoever holds it can read and change every user and organization, add themselves as an admin of any organization, and so reach every organization's machines as an admin. Keep it only in the Worker's secrets. If it leaks, roll it in the Clerk dashboard (API keys) and put the new one. If Clerk can't be reached, or refuses the key, every request that names an organization gets 503 `membership_unavailable`. Personal links keep working: connect and status for them never ask Clerk, and the list of machines falls back to the person's own, with a `runnerbox-organizations: unavailable` header saying organizations are missing.

The relay asks Clerk at most 300 times every 10 seconds in all, well under the 1,000 Clerk allows a production instance, and 120 times a minute for one person. Past either, organization requests get the same 503 until the window passes. A development instance allows only 100 every 10 seconds, so it hits Clerk's own limit first.

### Clerk's webhook

Optional, and only with the secret key. With it, the relay hears from Clerk when something changes, instead of only on the next request:

- **A member removed, or their role changed** (`organizationMembership.deleted`, `organizationMembership.updated`): the relay tells each of the organization's linked machines to end that member's sessions. A machine that's off misses it, and those sessions last until they expire, up to an hour.
- **An organization deleted** (`organization.deleted`): once Clerk's Backend API confirms it's gone, the relay unlinks its machines, releases their tunnels and DNS records, and drops its Slack destination.
- **A person deleted** (`user.deleted`): the same for their own machines. Machines they linked to an organization stay the organization's.

In the Clerk dashboard, under Webhooks, add an endpoint:

- URL: `https://relay.example.com/v1/clerk/webhook`
- Events: `organizationMembership.deleted`, `organizationMembership.updated`, `organization.deleted`, `user.deleted`. The relay answers others and does nothing.

Then copy the endpoint's signing secret (`whsec_…`) and, from `infra/relay`:

```bash
wrangler secret put CLERK_WEBHOOK_SECRET
```

The relay takes a message only with a valid Svix signature from the last 5 minutes, and each message once. If Clerk's Backend API can't answer, it fails the delivery with 503 and Svix retries. Whoever holds the secret can end members' sessions on your organizations' machines, but can't unlink one: that waits for Clerk to say the organization or person is gone. Rolling it in the dashboard and putting the new one is enough. Without it, or without `CLERK_SECRET_KEY`, the route answers 404.

### Limit who creates organizations

Whoever creates an organization is its admin (`creator_role`), and each organization holds 3 more links: 3 tunnels and DNS records in your Cloudflare account. With open organization creation, one account can make as many as it likes. In the dashboard's Organizations settings, turn off creating organizations for new users, or set a limit per user, and create your organizations yourself. For one user, by API:

```bash
echo '{"create_organization_enabled": false}' > no-orgs.json
pnpm dlx clerk@<version> api /users/<user id> -X PATCH --app <app id> --instance prod --file no-orgs.json --dry-run
```

Drop `--dry-run` to send it. `create_organizations_limit` sets a number instead.

## Link limits

Each owner, a person or an organization, holds 3 links. Linking a machine the owner already holds, under its pinned key, never counts, so a machine relinks even when its owner is over the cap. A refusal is 403 `{"error": "link_limit_reached", "maxLinks": 3}`, with the cap that applied.

### One owner's cap

A row in `link_limits` is that owner's exact cap, in place of 3 and of any paid plan, and Clerk isn't asked for an owner that has one. 0 stops new links. Machines already linked keep relinking. No route reads or writes it; from `infra/relay`:

```bash
wrangler d1 execute runnerbox-relay --remote --command "INSERT OR REPLACE INTO link_limits (owner_id, max_links) VALUES ('<user_ or org_ id>', 10)"
wrangler d1 execute runnerbox-relay --remote --command "DELETE FROM link_limits WHERE owner_id = '<user_ or org_ id>'"
```

### Paid plans (optional)

With Clerk Billing selling plans, `PLAN_LINK_LIMITS` in `wrangler.toml`'s `[vars]` says how many links each plan holds, people's and organizations' apart, by the plan's slug (its key in the Clerk dashboard). It needs `CLERK_SECRET_KEY` ([The secret key](#the-secret-key)). [relay-billing.md](relay-billing.md) walks through setting up the plans in Clerk, testing them, and protecting your account once sign-ups are open.

```toml
PLAN_LINK_LIMITS = "user:<plan slug>=10,org:<plan slug>=25"
```

Deploy again after changing it. Each number must be above 3. A value the relay can't read, or plans without `CLERK_SECRET_KEY`, stops every request and the scheduled cleanup until it's fixed; the reason is in the Worker's logs (`wrangler tail`). Unset, every owner has 3 and Clerk is never asked about plans.

- Clerk is asked only when a new link would pass an owner's 3, or the [ceiling on free links](#a-ceiling-on-free-links-optional) refuses it, with `GET /v1/users/{id}/billing/subscription` for a person or `GET /v1/organizations/{id}/billing/subscription` for an organization. A person's plans raise only their own cap, an organization's only its own.
- A plan counts while its subscription item is `active`, or `canceled` until the period it was paid for ends. `past_due` doesn't: a failed payment holds new links to 3 until it's paid, while machines already linked keep relinking. A free trial doesn't count either, since links made in it would outlast it. The highest number among the owner's plans is the cap.
- If Clerk doesn't answer within 5 seconds, fails, or answers something unexpected, the cap stays 3, or, at a full [ceiling](#a-ceiling-on-free-links-optional), the link is refused, and the Worker logs `planLookupFailed` with a short reason. Every owner at its cap or refused by the ceiling, subscribed or not, costs one lookup per refused link, up to 10 a minute per owner, within the relay's 300 every 10 seconds that membership lookups also use. Owners at the cap can spend those 300, and organizations are then unavailable until they refill.
- A link made under a plan stays after the plan ends, until it's unlinked; the next new link is refused.
- `GET /v1/link-usage` tells a signed-in client one owner's links and the cap a new one would be held to, for a meter: the person's own, or with `?org=<id>` an organization they belong to. Its plan lookup has budgets of its own, 6 a minute per owner, which the owner's members share, and 100 every 10 seconds in all. Past those, or if Clerk fails, the cap reads as unknown. A person's own usage spends nothing a link needs. An organization's costs a membership lookup, as every organization route does, from the same 300 every 10 seconds a link's plan lookup uses, at most 120 a minute per person.
- `PLANS_URL`, also in `[vars]`, names the https page where your plans are sold; `/v1/config` gives it to clients as `plansUrl`. A value that isn't an https URL, or that has a username or password, stops every request and the scheduled cleanup until it's fixed. [relay-billing.md](relay-billing.md#6-where-people-pay) has more.

### A ceiling on free links (optional)

Open sign-ups bound what each owner links, not how many owners there are, and your Cloudflare account limits how many tunnels it holds and the tunnel zone how many DNS records. `FREE_LINK_CEILING` in `wrangler.toml`'s `[vars]` is a backstop: no new free links once the relay holds that many links.

```toml
FREE_LINK_CEILING = "500"
```

- It counts every link the relay holds, paid ones too, since a link doesn't record what allowed it. Once the count reaches the number, a new link at the free cap is refused with 403 `{"error": "free_link_ceiling_reached"}`. The owner is under its own cap, so unlinking one of its machines won't help; it waits for you. The CLI prints `The relay holds as many links as its operator allows in all, so unlinking won't help: its operator has to raise the limit, or a paid plan, where the relay offers one, links past it.`, with your `PLANS_URL` in place of "a paid plan, where the relay offers one," when you set it.
- It never stops a machine relinking, or an owner with a row in `link_limits` (you chose that number). An owner refused at the ceiling is asked about plans exactly as one at its cap is: with `PLAN_LINK_LIMITS`, one lookup per refused link, up to 10 a minute per owner, within the relay's shared 300 every 10 seconds. A paid owner then links up to its plan's number.
- A paying owner holding fewer than 3 links never needed that lookup before, and at the ceiling it does. If Clerk fails or doesn't answer, or the owner's 10 a minute or the relay's 300 are spent, its new link is refused with `free_link_ceiling_reached` like a free one: letting it through would hand out free links past the ceiling. So a full ceiling and a spent lookup budget together hold paying owners' new links too, until the budget refills or you raise the ceiling. Their relinks are never held.
- Each scheduled run logs `links` beside the sweep's counts: `total`, `ceiling`, and `nearCeiling`, true from 80% of it. From 80% it also logs a `nearFreeLinkCeiling` line of its own, so `wrangler tail` shows it coming.
- To pick a number, look up your own account's tunnel limit and your tunnel zone's DNS record limit; Cloudflare sets them by plan and account, so check yours rather than a number from elsewhere. Stay under the lower of the two, with room for the links paid owners and owners with a `link_limits` row make past it. The ceiling counts links, so tunnels and DNS records still waiting to be torn down after an unlink are on top of it: leave room for them too.
- To raise it, change the number and deploy again. Unset or blank, there's no ceiling. A value that isn't a whole number above 0 stops every request and the scheduled run until it's fixed; the reason is in the Worker's logs.
- It doesn't stop many accounts from filling the free allowance and shutting other free owners out. Raise the ceiling, or remove those accounts' links: deleting an account in Clerk unlinks its machines when [Clerk's webhook](#clerks-webhook) is set up.

## What it costs

Per linked environment the relay makes one Cloudflare Tunnel, one proxied DNS record and a few D1 rows; each app connection is a few Worker requests and D1 queries. Check current prices before you rely on these:

- **Cloudflare Tunnel**: no per-tunnel charge on Cloudflare's free plan as this was written. T3 Code's notes say tunnels are billed whether or not a connector is attached, so confirm on your plan.
- **DNS records**: free.
- **Workers**: the free plan has a daily request allowance far above what a few environments use; the paid plan has a monthly base fee.
- **D1**: the free plan's limits are far above this use.
- **Clerk**: free up to its monthly active user allowance.
- **The tunnel domain**: its yearly registration.
- **Advanced Certificate Manager**: a monthly fee, only if your tunnel hostnames are more than one level deep (step 1).

## Reclaiming idle tunnels

A machine that sleeps or shuts down leaves its tunnel behind. If your plan bills tunnels whether or not a connector is attached, that's a charge for nothing. The relay can reclaim them, every five minutes, from the cron trigger in `wrangler.example.toml`. `RELAY_TUNNEL_CLEANUP_MODE` sets what a sweep does:

- `off`, the default: nothing.
- `dry-run`: counts what it would delete and logs the counts, deleting nothing. Run it for a while first and read the Worker's logs (`wrangler tail`).
- `enabled`: deletes them.

The mode is read when the Worker is deployed, so change it in `wrangler.toml` and run `wrangler deploy` again.

A sweep deletes a tunnel only when Cloudflare has reported it down for five minutes, or never connected and at least an hour old, and only when its machine registered that it can replace it, which `serve` does on every start. It deletes the tunnel alone: the hostname, its DNS record and the link stay, so when the machine comes back, `serve` asks for a new tunnel under the same hostname, and your apps reconnect at the same address within a minute or two. A tunnel the relay has no record of is never deleted; clear those in the dashboard (Zero Trust, Networks, Tunnels, names starting `rbx-`). Each sweep makes at most 10 list requests and 100 deletions, stops early on a Cloudflare rate limit, and stops after 90 seconds.

What it saves is one tunnel's charge for every machine that's off, for as long as it's off. On a plan where tunnels are free, it saves nothing but clutter, and you can leave it `off`.

Whatever the mode, the same scheduled run finishes unlinks whose tunnel or DNS record Cloudflare failed to delete: at most 20 a run, each first after 5 minutes and then backing off to at most every 6 hours while Cloudflare keeps failing. The Worker's logs show them under `teardowns`, and each failure as a `teardownDeferred` line naming the owner's and environment's IDs, the hostname, the tunnel's name and Cloudflare's answer. A tunnel and DNS record the relay made for a link removed while it was making them, and couldn't delete at once, are retried the same way. Until that DNS record is gone, linking that machine again gets `tunnel_provisioning_failed`, since Cloudflare refuses a second record for the hostname; it clears by itself once the sweep deletes the record, about 5 minutes later, or longer while Cloudflare keeps failing.

## Verify after deploying

The local tests fake Clerk and Cloudflare, so these only show once deployed:

- `runnerbox link` signs in through Clerk, and `--device` shows a code.
- The tunnel comes up: `runnerbox link-status`, then `curl https://rbx-<16 hex>.example.net/.well-known/runnerbox/environment`.
- The desktop app signs in, lists the environment, and connects.
- Clerk's OAuth access tokens verify at the relay as JWTs.
- With organizations on, `GET /v1/owners` lists a member's organizations, and a member removed in Clerk is refused on their next request.
- With reclaim at `dry-run`, a machine that's been off for five minutes shows up in the logged counts under `wouldDelete`; at `enabled`, its tunnel goes and comes back when `serve` restarts.

## Troubleshooting

| What you see | Why, and what to do |
| --- | --- |
| wrangler asks which account to use, or fails because it can't ask | Your login has more than one account. Add `account_id` to `wrangler.toml`. |
| `wrangler deploy` uploads the Worker, then fails on the cron trigger with error 10063 | The account has no workers.dev subdomain yet. Open Workers & Pages once in the dashboard, then deploy again. |
| `openssl` says "Algorithm ed25519 not found" | That's macOS's LibreSSL. Use OpenSSL 3 or newer, such as Homebrew's `openssl@3`. |
| `curl` can't resolve the relay or a tunnel hostname just after it was made | A cached "no such host" from an earlier lookup, kept up to half an hour. Use another resolver or `curl --resolve`. |
| A hostname fails with "DNS points to prohibited IP" (error 1000) | The quick scan copied proxy addresses in as A or AAAA records. Replace them with the real records from a zone file export. |
| `link` fails with `not_signed_in` | The relay refused the Clerk token. Check that the instance issues JWT access tokens (step 3), and that `CLERK_FRONTEND_API` and both client IDs in `wrangler.toml` match the production instance. |
| The browser sign-in fails at Clerk's redirect | The redirect URI doesn't match. It must be `http://127.0.0.1/callback`, and Clerk must accept any port on it. |
| `link` fails with `tunnel_provisioning_failed` | Cloudflare refused a call. Check the token's two policies and run the checks in step 2. Check that `CLOUDFLARE_ZONE_ID` is the tunnel zone's and that it's in `CLOUDFLARE_ACCOUNT_ID`'s account. |
| `link` says the account or organization already has its cap of linked machines (`link_limit_reached`) | The account, or the organization, already holds as many links as its cap, which the answer's `maxLinks` names. Unlink one first, or see [Link limits](#link-limits). If a paid plan should have raised it, check the Worker's logs for `planLookupFailed`. |
| `link` fails with `link_rate_limited` | The account, or the organization, linked 20 times today. Try again after midnight UTC. |
| `link` fails with `link_failures_limited` | 10 links failed at Cloudflare in the last 10 minutes. Check the Worker's logs and Cloudflare's status, then try again. |
| `link` fails with `teardown_pending` | The machine was unlinked and Cloudflare hasn't deleted its old tunnel yet. The relay tries again after 5 minutes, then backs off; link again after that. If it still fails after an hour, Cloudflare is refusing the delete: see the next row. |
| `link` keeps failing with `teardown_pending`, and the Worker's logs repeat `teardownDeferred` for that machine | Cloudflare refuses to delete its tunnel or DNS record for good, most often because the API token lost a permission. Find the line with `wrangler tail` (or the Worker's logs in the dashboard), filtered on the machine's `environmentId`: it names the `tunnelName` and `hostname`, and the `error` gives Cloudflare's status. Either give the token back the two permissions in [step 2](#2-cloudflare-api-token), or delete the tunnel (Zero Trust, Networks, Tunnels, by `tunnelName`) and the CNAME record for `hostname` by hand; once they're gone Cloudflare answers 404, which counts as done. The next retry comes within 6 hours; to have it now, run `wrangler d1 execute runnerbox-relay --remote --command "UPDATE allocations SET teardown_retry_at = 0 WHERE environment_id = '<id>' AND state = 'deleting'"`, then link again, which retries it first. |
| A request fails with `organizations_not_configured` | It named an organization, and the relay has no `CLERK_SECRET_KEY`. See [Organizations](#organizations-optional). |
| Clerk shows the webhook's deliveries failing with 401 | `CLERK_WEBHOOK_SECRET` isn't this endpoint's signing secret. Put it again from the endpoint's page. |
| Clerk shows the webhook's deliveries failing with 503 | The relay couldn't ask Clerk's Backend API whether the organization or person is gone. Svix retries; check `CLERK_SECRET_KEY` if it keeps failing. |
| A request fails with `membership_unavailable` | The relay couldn't read memberships from Clerk: Clerk is down, `CLERK_SECRET_KEY` is wrong or rolled, the relay's lookup cap is spent for the next few seconds, or the person is in more than 1,000 organizations. Personal links still work. |
| `link` fails with `admin_required` or `not_a_member` | Only an organization's admins link machines to it. Check the person's role in Clerk. |
| `link` fails with `environment_key_mismatch` | The link is pinned to a key this machine no longer has. Delete its row, as step 6 shows. |
| The app can reach the relay but not the environment from one network | That network's DNS filter may block the tunnel domain's TLD. Try another network to confirm; a plain `.com` or `.net` avoids it. |
