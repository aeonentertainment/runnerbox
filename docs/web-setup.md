# Hosting the web app

The hosted web app is the same UI as the desktop app, served from a hostname of your own, such as `app.example.com`. A person signs in with Clerk in the page, the page asks the relay for their linked machines, and it connects to each one through its tunnel with a Connect session, which only reads. It keeps no server token, key or machine list in the browser's storage.

Nothing in this repo deploys it. Nightly and stable releases carry the bundle as `runnerbox-web.tar.gz` with its `.sha256`; these are the steps to host it on Cloudflare (Workers static assets, no Worker code), in order. Every value that looks like `example.com`, `example.net` or `<...>` is a placeholder for your own.

The page can't sign anyone in yet: the sign-in shell, Clerk in the page, comes in a later release. Until then a deploy shows the app signed out, which is enough to check the hosting and headers.

## What you need

- A relay deployed as [connect-setup.md](connect-setup.md) describes, on `relay.example.com`, with tunnels under `example.net`.
- Its Clerk production instance, with its Frontend API on `clerk.example.com`.
- A hostname for the app on the same domain as the Clerk instance, such as `app.example.com`, in a zone in the relay's Cloudflare account. Use it for nothing else.
- A checkout of this repository at the release you deploy, Node 22.19 or newer, pnpm, `tar` and GitHub's `gh`. `wrangler` below means `pnpm dlx wrangler@<version>`, as in [the relay README](../infra/relay/README.md#tools).

## 1. A Clerk JWT template for the relay

In the Clerk dashboard, under JWT templates, create a template. Its claims name the relay's issuer as the audience, exactly as `RELAY_ISSUER` has it, with no trailing slash:

```json
{ "aud": "https://relay.example.com" }
```

Keep the default lifetime of 60 seconds. The relay refuses a browser token that lasts more than 5 minutes. Note the template's name for the next step.

## 2. Turn the web app on at the relay

In `infra/relay/wrangler.toml`, set the three values under `[vars]` and deploy the relay again ([the relay README](../infra/relay/README.md#hosted-web-app-optional) explains each):

```toml
CLERK_PUBLISHABLE_KEY = "<the instance's publishable key>"
CLERK_WEB_JWT_TEMPLATE = "<the template's name>"
WEB_APP_ORIGINS = "https://app.example.com"
```

```bash
cd infra/relay && wrangler deploy
curl -s https://relay.example.com/v1/config     # now names clerkPublishableKey and webJwtTemplate
```

Without all three, the relay accepts no browser sign-in.

## 3. Clerk's allowed origins

A production instance accepts requests from pages on its own domain and its subdomains, so `app.example.com` beside `clerk.example.com` needs nothing more. On another domain, the instance must list the app's origin in `allowed_origins`, through Clerk's Backend API (`PATCH /v1/instance` with `{"allowed_origins": ["https://app.example.com"]}`, signed with the instance's secret key). That list replaces any earlier one, so include every origin it already allows. Prefer the same domain: Clerk's session cookie lives on the instance's domain.

## 4. Get the release

From the checkout, at the tag you deploy:

```bash
git checkout v<version>
cd infra/web
gh release download v<version> --repo owner/name --pattern 'runnerbox-web.tar.gz*'
```

Both files land in `infra/web`, which ignores them.

## 5. Prepare the site

```bash
node src/prepare.ts --artifact runnerbox-web.tar.gz \
  --relay https://relay.example.com --clerk-frontend-api clerk.example.com --tunnel-domain example.net \
  --out site
```

It checks the archive against its sha256, unpacks it into `site`, which must not exist yet, and writes two files beside the bundle:

- `config.json`, naming the relay. The app reads it on load, and stops rather than guess if it's missing or not as expected.
- `_headers`, with the page's Content Security Policy and other headers, built from the three values. The page may connect only to itself, the relay, the Clerk Frontend API and the tunnel hostnames (`https://*.example.net`, `wss://*.example.net`), runs only its own scripts and Cloudflare Turnstile (Clerk's bot check), and can't be framed.

It refuses an archive that doesn't match its sha256, holds its own `config.json` or `_headers`, holds a link or a path outside itself, or has no `index.html`, and leaves nothing behind. The sha256 comes from the same release as the archive, so it catches a broken or swapped download, not a release someone else published.

With one zone for both the relay and tunnels (connect-setup step 1), the tunnel domain is that zone, and the page may connect to every hostname in it.

## 6. The DNS record and the deploy

```bash
cp wrangler.example.toml wrangler.toml
```

Set `routes` to your hostname, and `account_id` if your login has more than one account. Then:

```bash
wrangler deploy
```

The route is a custom domain, so the deploy adds the hostname's DNS record and certificate itself. The hostname must have no record yet; delete an old one first. `workers_dev` and preview URLs are off, so the app has no second origin.

To update, download the next release, prepare it into a new directory (or delete `site` first) and deploy again.

## 7. Verify

```bash
curl -sI https://app.example.com/ | grep -i -e content-security-policy -e x-content-type-options -e referrer-policy
curl -si https://app.example.com/config.json    # application/json, {"relayUrl":"https://relay.example.com"}, Cache-Control: no-store
curl -s https://app.example.com/settings | head -c 60   # the app's index.html
curl -si -X OPTIONS https://relay.example.com/v1/environments \
  -H 'Origin: https://app.example.com' -H 'Access-Control-Request-Method: GET' \
  -H 'Access-Control-Request-Headers: authorization' | grep -i access-control-allow-origin
```

In a browser, with the developer tools open:

- **Signed out:** the app loads with no environments, Settings, Environments shows Runnerbox Connect signed out, and the console shows no Content Security Policy violation.
- **Signed in, no machines** (once the sign-in shell ships): signing in lists no environments and offers nothing to pair; machines are linked with `runnerbox link` on each machine.
- **Signed in, with machines:** each linked machine is listed and connects through its tunnel. Its pages show history and runners, with no composer, triage, access or update controls, since a Connect session only reads. Signing out empties the list.

## Troubleshooting

| What you see | Why, and what to do |
| --- | --- |
| The page says runnerbox can't start because of `config.json` | `config.json` is missing, unreachable or not as expected. Prepare the site again; don't edit `config.json` by hand. |
| The console shows a CSP violation for a tunnel hostname | The tunnel domain given to `prepare.ts` isn't the relay's `TUNNEL_BASE_DOMAIN`. |
| The relay answers the page with no `access-control-allow-origin` | `WEB_APP_ORIGINS` doesn't name the page's origin exactly, or the relay wasn't deployed again after it was set. |
| `wrangler deploy` fails on the route | The hostname already has a DNS record, or its zone isn't in the account. |
