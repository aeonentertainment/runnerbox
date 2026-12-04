# Hosting the web app

The hosted web app is the same UI as the desktop app, served from a hostname of your own, such as `app.example.com`. A person signs in with Clerk in the page, the page asks the relay for their linked machines, and it connects to each one through its tunnel with a Connect session. A member's session reads; an organization admin's, or a person's on their own link, can also change review settings and memory within the bounds the machine's owner set, and nothing else. It keeps no server token, key or machine list in the browser's storage.

Nothing in this repo deploys it. Nightly and stable releases carry the bundle as `runnerbox-web.tar.gz` with its `.sha256` and, once the repository signs releases, its `.sig`; these are the steps to host it on Cloudflare (Workers static assets, no Worker code), in order. Every value that looks like `example.com`, `example.net` or `<...>` is a placeholder for your own.

The page can't sign anyone in yet: the sign-in shell, Clerk in the page, comes in a later release. Until then a deploy shows the app signed out, which is enough to check the hosting and headers.

## What you need

- A relay deployed as [connect-setup.md](connect-setup.md) describes, on `relay.example.com`, with tunnels under `example.net`.
- Its Clerk production instance, with its Frontend API on `clerk.example.com`.
- A hostname for the app on the same domain as the Clerk instance, such as `app.example.com`, in a zone in the relay's Cloudflare account. Use it for nothing else.
- A checkout of this repository at the release you deploy, Node 22.19 or newer, pnpm and GitHub's `gh`. `wrangler` below means `pnpm dlx wrangler@<version>`, as in [the relay README](../infra/relay/README.md#tools).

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

The archive, its `.sha256` and its `.sig` land in `infra/web`, which ignores them.

## 5. Prepare the site

```bash
node src/prepare.ts --artifact runnerbox-web.tar.gz --version <version> \
  --relay https://relay.example.com --clerk-frontend-api clerk.example.com --tunnel-domain example.net \
  --out site
```

`<version>` is the tag without its `v`. Before unpacking anything, it checks the archive against its sha256, and the signature against `release-keys.json` in this checkout, for that version. So the checkout must be at the release's tag. A release's signature covers this one file, so `runnerbox.js.sig` can't stand in for it. Any signed release passes, an older one included: nothing stops an old release going out again, so check `<version>` is the one you mean. It then reads every entry itself, without `tar`, and refuses the archive if any entry is:

- anything but a plain file or directory (a link of either kind included);
- a path that's absolute or climbs out;
- a root name starting with `.` or `_` (what Cloudflare reads as configuration), or `config.json`;
- a service worker, or any page other than `index.html`;
- one of more than 1000 entries, or past 64 MB unpacked.

It unpacks into `site`, which must not exist yet, and removes what it made if anything fails. It then writes two files beside the bundle:

- `config.json`, naming the relay. The app reads it on load, and stops rather than guess if it's missing or not as expected.
- `_headers`, with the page's Content Security Policy and other headers, built from the three values. The page may connect only to itself, the relay, the Clerk Frontend API and the tunnel hostnames (`https://*.example.net`, `wss://*.example.net`). It runs only its own scripts and Cloudflare Turnstile (Clerk's bot check), starts no worker, and can't be framed.

A bundle you built yourself has no signature. `--unsigned-local-build`, in place of `--version`, skips that check and says so. Nothing then vouches for who built it.

The tunnel domain must be one you own, such as `example.net`, never a public suffix such as `co.uk`. The script can't tell them apart, and `*.co.uk` would let the page connect to every site under it. Even your own tunnel domain is wide: anyone with an account on your relay can link a machine and get a hostname under it. So a script injected into the page could send what it reads to such a machine.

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
curl -si https://app.example.com/config.json    # application/json, {"relayUrl":"https://relay.example.com"}, Cache-Control: no-cache
curl -s https://app.example.com/_headers | head -c 60   # the app's index.html, never the headers file
curl -s https://app.example.com/settings | head -c 60   # the app's index.html
curl -si -X OPTIONS https://relay.example.com/v1/environments \
  -H 'Origin: https://app.example.com' -H 'Access-Control-Request-Method: GET' \
  -H 'Access-Control-Request-Headers: authorization' | grep -i access-control-allow-origin
```

In a browser, with the developer tools open:

- **Signed out:** the app loads with no environments, Settings, Environments shows Runnerbox Connect signed out, and the console shows no Content Security Policy violation.
- **Signed in, no machines** (once the sign-in shell ships): signing in lists no environments and offers nothing to pair; machines are linked with `runnerbox link` on each machine.
- **Signed in, with machines:** each linked machine is listed and connects through its tunnel. Its pages show history and runners, with no composer, triage, access or update controls, which Connect never grants. On an admin's session, Settings, Reviews can be changed for repositories in the GitHub accounts the machine's owner approved, unless the machine was linked with `--members-only`; on a member's it's read-only. Signing out empties the list.

### Untested until a first deploy

None of this has run against Cloudflare or Clerk. Tick these off on the first deploy:

- [ ] `_headers` applies to the single-page fallback's responses (`/settings`), not only to files.
- [ ] `_headers` itself is never served.
- [ ] A deep link the single-page fallback serves (`/settings`) gets no `Cache-Control` from `_headers`, only Cloudflare's default: check that default makes the browser check again.
- [ ] The custom-domain route creates the DNS record and certificate.
- [ ] `preview_urls = false` leaves no preview URL.
- [ ] Clerk accepts the app's origin, and, on another domain, `allowed_origins` is set as step 3 says.
- [ ] The JWT template's default lifetime is 60 seconds.
- [ ] A bundled clerk-js loads nothing from elsewhere (once the sign-in shell ships).
- [ ] Turnstile and `img.clerk.com` are the only third-party sources the sign-in uses.
- [ ] The release workflow's `web` job, with its GNU tar flags, has never run: check the first nightly carries `runnerbox-web.tar.gz` and its `.sha256` and `.sig`.

## Troubleshooting

| What you see | Why, and what to do |
| --- | --- |
| The page says runnerbox can't start because of `config.json` | `config.json` is missing, unreachable or not as expected. Prepare the site again; don't edit `config.json` by hand. |
| `prepare.ts` says the archive isn't signed for the version | `--version` isn't the release's (no `v`), or the checkout isn't at its tag, so `release-keys.json` differs. |
| `prepare.ts` says `release-keys.json` has no keys | Releases from this repository aren't signed yet. Only a bundle you built and checked yourself should go out with `--unsigned-local-build`. |
| The console shows a CSP violation for a tunnel hostname | The tunnel domain given to `prepare.ts` isn't the relay's `TUNNEL_BASE_DOMAIN`. |
| The relay answers the page with no `access-control-allow-origin` | `WEB_APP_ORIGINS` doesn't name the page's origin exactly, or the relay wasn't deployed again after it was set. |
| `wrangler deploy` fails on the route | The hostname already has a DNS record, or its zone isn't in the account. |
