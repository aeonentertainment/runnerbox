# Hosting the web app

The hosted web app is the same UI as the desktop app, served from a hostname of your own, such as `app.example.com`. A deploy is one of two kinds:

- **Pairing only**, the smaller: no relay and no Clerk. A person pairs each machine by its address and a code from `runnerbox pair`, with no account. The page keeps each pairing in the browser's IndexedDB, its token bound to a key no script can read out.
- **With a relay**: the page also signs a person in with Clerk, asks the relay for their linked machines, and connects to each one through its tunnel with a Connect session. A member's session reads; an organization admin's, or a person's on their own link, can also change review settings and memory within the bounds the machine's owner set, and nothing else. Connect routes, keys and sessions stay in the page's memory.

Nothing in this repo deploys it. Nightly and stable releases carry the bundle as `runnerbox-web.tar.gz` with its `.sha256` and, once the repository signs releases, its `.sig`; these are the steps to host it on Cloudflare (Workers static assets, no Worker code), in order. Every value that looks like `example.com`, `example.net` or `<...>` is a placeholder for your own.

With a relay, the app opens on Sign in, with pairing by address a link under it for a machine with no account, and Settings, Environments offers Sign in under Runnerbox Connect. Both open Clerk's own sign-in in its window over the page. Clerk's script and its UI are bundled with the app, and the page loads them only when `config.json` names a relay whose `/v1/config` gives a publishable key. A pairing-only site never loads them.

## What you need

- A hostname for the app, such as `app.example.com`, in a zone in your Cloudflare account. Use it for nothing else.
- A checkout of this repository at the release you deploy, Node 22.19 or newer, pnpm and GitHub's `gh`. `wrangler` below means `pnpm dlx wrangler@<version>`, as in [the relay README](../infra/relay/README.md#tools).

With a relay (`--relay` in step 5), also:

- A relay deployed as [connect-setup.md](connect-setup.md) describes, on `relay.example.com`, with tunnels under `example.net`.
- Its Clerk production instance, with its Frontend API on `clerk.example.com`.
- The app's hostname on the same domain as the Clerk instance, in a zone in the relay's Cloudflare account.

Steps 1 to 3 are for a site with a relay. A pairing-only site starts at step 4.

## 1. A Clerk JWT template for the relay (with a relay only)

In the Clerk dashboard, under JWT templates, create a template. Its claims name the relay's issuer as the audience, exactly as `RELAY_ISSUER` has it, with no trailing slash:

```json
{ "aud": "https://relay.example.com" }
```

Keep the default lifetime of 60 seconds. The relay refuses a browser token that lasts more than 5 minutes. Note the template's name for the next step.

## 2. Turn the web app on at the relay (with a relay only)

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

## 3. Clerk's allowed origins (with a relay only)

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
node src/prepare.ts --artifact runnerbox-web.tar.gz --version <version> --out site
```

That prepares a pairing-only site, and says so. With a relay, add `--relay https://relay.example.com`.

`<version>` is the tag without its `v`. Before unpacking anything, it checks the archive against its sha256, and the signature against `release-keys.json` in this checkout, for that version. So the checkout must be at the release's tag. A release's signature covers this one file, so `runnerbox.js.sig` can't stand in for it. Any signed release passes, an older one included: nothing stops an old release going out again, so check `<version>` is the one you mean. It then reads every entry itself, without `tar`, and refuses the archive if any entry is:

- anything but a plain file or directory (a link of either kind included);
- a path that's absolute or climbs out;
- a root name starting with `.` or `_` (what Cloudflare reads as configuration), or `config.json`;
- a service worker, or any page other than `index.html`;
- one of more than 1000 entries, or past 64 MB unpacked.

It unpacks into `site`, which must not exist yet, and removes what it made if anything fails. It then writes two files beside the bundle:

- `config.json`, naming the relay, or `{}` with none. The app reads it on load, and stops rather than guess if it's missing or not as expected.
- `_headers`, with the page's Content Security Policy and other headers. The page may connect to itself, any HTTPS or WSS host, since it pairs with servers at addresses people type, and this machine's loopback. That covers Clerk's Frontend API. It runs only its own scripts and, with a relay, Cloudflare Turnstile (Clerk's bot check, in a frame too), Clerk's fraud and bot protection from `*.protect.clerk.com` (a script and frames; it also connects on ports other than 443, which `https:` allows), Stripe.js and its frames (Clerk Billing's checkout, from `js.stripe.com`, its subdomains and, for 3-D Secure, `hooks.stripe.com`) and Clerk's images from `img.clerk.com`. It starts no worker but, with a relay, the one Clerk makes from a `blob:` for its session timers. It can't be framed. Pages are marked `no-transform`, so the host's edge doesn't rewrite them (Cloudflare's Web Analytics, for one, otherwise adds a script the policy then blocks).

With a relay, it also writes the same policy into `index.html`'s own `<meta>` tag, which as built is the desktop app's and would block Clerk, since a browser enforces both.

A bundle you built yourself has no signature. `--unsigned-local-build`, in place of `--version`, skips that check and says so. Nothing then vouches for who built it.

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
curl -si https://app.example.com/config.json    # application/json, Cache-Control: no-cache, no-transform, and {} (or {"relayUrl":"https://relay.example.com"} with a relay)
curl -s https://app.example.com/_headers | head -c 60   # the app's index.html, never the headers file
curl -s https://app.example.com/settings | head -c 60   # the app's index.html
curl -sI https://app.example.com/settings | grep -i cache-control   # no-cache, no-transform, as on every page
# With a relay only:
curl -si -X OPTIONS https://relay.example.com/v1/environments \
  -H 'Origin: https://app.example.com' -H 'Access-Control-Request-Method: GET' \
  -H 'Access-Control-Request-Headers: authorization' | grep -i access-control-allow-origin
```

In a browser, with the developer tools open:

- **Pairing only:** the app loads with no environments, Settings, Environments has no Runnerbox Connect, the network panel shows no request for Clerk, and the console shows no Content Security Policy violation.
- **With a relay, signed out:** the app loads on No machine connected, with Sign in as its first step and the `runnerbox link` command as its second, Settings, Environments shows Runnerbox Connect with Sign in, and the console shows no Content Security Policy violation. Sign in opens Clerk's sign-in in a window over the page.
- **Signed in, no machines:** the first step says Signed in, and the second lists no environments; machines are linked with `runnerbox link` on each machine, and coming back to the tab lists them. The bar then holds Clerk's own organization switcher, which names the organization active in Clerk and is where one is created and its members invited, and Clerk's account button, whose menu opens the account and signs out. The list still holds the person's own machines and every organization's they belong to: the relay reads memberships from Clerk, not the active organization.
- **Signed in, with machines:** each linked machine is listed and connects through its tunnel. Its pages show history and runners, with no composer, triage, access or update controls, which Connect never grants. On an admin's session, review settings (Code Review, Repositories, and Settings, Reviews) can be changed for repositories in the GitHub accounts the machine's owner approved, unless the machine was linked with `--members-only`; on a member's it's read-only. Signing out empties the list.

### Untested until a first deploy

A first deploy has run with a relay, and ticked what it showed. The rest is still to check:

- [x] `_headers` applies to the single-page fallback's responses (`/settings`), not only to files. The CSP was on `/settings`.
- [x] `_headers` itself is never served. `/_headers` answered with the page.
- [x] A deep link the single-page fallback serves (`/settings`) gets no `Cache-Control` from `_headers`, only Cloudflare's default: check that default makes the browser check again. It got `public, max-age=0, must-revalidate`, which does, from a release that set `Cache-Control` on `/` and `/index.html` only. `_headers` now sets its own on every page, deep links included: see the next item.
- [x] A deep link (`/settings`) gets `Cache-Control: no-cache, no-transform`, and with Web Analytics on for the zone, the page has no script from `static.cloudflareinsights.com`. A second deploy with these rules showed both, in Chromium, with no policy violation in the console; an asset kept `public, max-age=31536000, immutable`.
- [x] The custom-domain route creates the DNS record and certificate. It did, and refuses while the hostname has any record, as step 6 says.
- [ ] `preview_urls = false` leaves no preview URL.
- [ ] Clerk accepts the app's origin, and, on another domain, `allowed_origins` is set as step 3 says.
- [x] The JWT template's default lifetime is 60 seconds. It was.
- [ ] A bundled clerk-js loads nothing from elsewhere.
- [ ] Turnstile, `*.protect.clerk.com` and `img.clerk.com` are the only third-party sources the sign-in uses, and the console reports no blocked `protect.clerk.com` script.
- [ ] Signing in with an email code, and with each social provider the instance offers, finishes on the page it started on. A provider comes back to the page it left, where Clerk opens its window again to finish.
- [ ] Signing up, where the instance allows it, shows Turnstile and finishes.
- [ ] With Clerk Billing on, a checkout with Stripe's test cards finishes, one that asks for 3-D Secure included, with no policy violation, and loads nothing from outside but Stripe's hosts and the Frontend API.
- [ ] Signing in as a member of an organization: the row names the active organization, and the organization's machines are listed.
- [x] The release workflow's `web` job, with its GNU tar flags, runs: the first nightly carried `runnerbox-web.tar.gz` with its `.sha256` and `.sig`.

### Unchecked in a real browser until a first deploy

Pairing in the page has run only against a stand-in for the browser's storage, and a pairing-only site only loaded in Chromium. Every line in [Pairing from the page](#pairing-from-the-page) about what a browser does is unverified until this list has been run. Do each item in Chrome, Firefox and Safari, and note the browser and its version beside each tick.

- [ ] **Pair from a link.** `runnerbox pair --address <the server's address> --app https://app.example.com` on the server, then open the link it prints: the link leaves the address bar at once, Back doesn't bring it back, Add environment opens with the server's host on its own line, and Pair connects.
- [ ] **Pair by a typed address.** Settings, Environments, Add environment, type the address and a fresh code: it connects, with the scopes `runnerbox pair` printed.
- [ ] **Reload.** The pairing is still there and connects with no new code.
- [ ] **A second tab.** The pairing shows there too. Forget it in one tab: the other stops using it at once. Pair it again in either tab, then reload the other: the new pairing is there and connects.
- [ ] **A private window.** Pairing is refused with "This browser won't let the page keep a pairing, as some private windows don't. Pair from a normal window.", or it works and is gone once the window closes. Note which.
- [ ] **A loopback address.** From the machine running `serve`, pair with `http://127.0.0.1:4517`: note whether the browser lets an HTTPS page reach it, asks first, or refuses.
- [ ] **The persistence request.** After the first pairing, note whether the browser shows a prompt, and what `await navigator.storage.persisted()` says in the console.
- [ ] **Safari's seven-day eviction.** Pair in Safari, then don't open the site for more than seven days: note whether the pairing is gone.
- [ ] **A revoked pairing.** Revoke the page's session under the server's Access, from the desktop app: the page says "This pairing ended: it was revoked, or went 30 days unused. Pair again." Pairing again connects.
- [ ] **A used or expired code.** Pair with a code already used, or one older than 15 minutes: "That pairing code is wrong, used or expired."
- [ ] **Plain HTTP to another host.** Type `http://` and a host other than `127.0.0.1` or `localhost`: "Use the server's address alone: https://, or http:// to 127.0.0.1 or localhost on this machine, with nothing after the host."
- [ ] **Sign-out, with a relay.** Signed in to Connect, with one machine paired by address and one linked: signing out takes away the linked one and keeps the paired one, still connected.
- [ ] **No relay at all.** On a pairing-only site: no Clerk request in the network panel, no Runnerbox Connect anywhere in Settings, and the Slack row says alerts need a linked server.

## Pairing from the page

Unverified in real browsers until the list above has been run.

The page talks to each server straight from the browser. It never goes through the site's host, so the server needs an address the browser can reach over HTTPS, as [the next section](#putting-serve-behind-https) shows. The one exception is `http://127.0.0.1` or `http://localhost` on the machine with the browser, which the page's policy allows, but a browser may still stop an HTTPS page from reaching loopback.

Whoever runs the app's site controls the page, so they can use every pairing made there, with its scopes, until it's revoked. Pair only on an app you run or trust. For any other, pair with a code from `runnerbox pair --scopes` limited to what it needs, and revoke the session under the server's Access when you're done.

In the app, Settings, Environments, Add environment takes the address and a code from `runnerbox pair` on that machine. A pairing link fills in both for you. On the server's machine, `runnerbox pair --address https://runner.example.com --app https://app.example.com` prints the code and a link, `https://app.example.com/pair#address=…&code=…`, which works once, for 15 minutes. Opened from a link, the form shows the server's host on its own line before you pair. The link hands the app's page the code, so name only an app you run or trust with `--app`.

Pairing needs no account. The page keeps each pairing in the browser's IndexedDB for this site: the server's address and key, and a session token bound to a key the page made, which no script can read out. The token alone gets nothing. Some limits come from the browser:

- Safari deletes a site's storage after seven days without a visit, and with it the pairings. After the first pairing the page asks once for persistent storage, which a browser may refuse.
- A private window keeps nothing past its own life, and some refuse storage outright; pairing then says to use a normal window.
- Forgetting a pairing in one tab tells the others, which stop using it at once.
- A pairing ends after 30 days unused, or when it's revoked under the server's Access; the page then says to pair again.

Signing out of Connect, on a site with a relay, forgets the linked machines and keeps the paired ones. So does a session Clerk ends on its own, as when it expires or another tab signs out. If Clerk doesn't answer the sign-out, the row says this browser is still signed in to Clerk and offers Sign out again; until one gets through, a reload signs it back in.

## Putting serve behind HTTPS

`serve` listens on `127.0.0.1:4517` and speaks plain HTTP. Leave it there, and put something in front of it that ends HTTPS. `serve` answers at the root of its address, so the proxy can't put it under a path.

**Tailscale, recommended.** On the server's machine, `tailscale serve --bg 4517` serves it at `https://<machine>.<tailnet>.ts.net`, with a certificate Tailscale gets for you, to devices on your tailnet only. Turn on HTTPS for the tailnet first, in its DNS settings. Pair with that address from a browser on a device in the tailnet. Devices on your tailnet include other members' devices, if the tailnet is shared. Never use `tailscale funnel` for this: it serves the address to the public internet.

**Your own proxy.** Any reverse proxy that ends TLS and passes WebSockets through works. With Caddy, this site block gets a certificate and forwards both:

```
runner.example.com {
	reverse_proxy 127.0.0.1:4517
}
```

Pair with `https://runner.example.com`. This puts `serve` on the public internet. `serve` can't tell it's behind a proxy, since it's still bound to loopback, so it doesn't warn as it does with `--host`.

Either way, what reaches that address reaches `serve`:

- Anyone who can reach it can try a pairing code, from any page or program: the server doesn't check which site a page comes from. Codes are 100 random bits, work once and last 15 minutes.
- The descriptor at `/.well-known/runnerbox/environment`, with the machine's label, ID and version, is public there.
- The proxy must pass the `Origin` header through unchanged. A request with no `Origin` is taken as local, from the CLI or the desktop app, and may pair without a key; one with it from a web page must prove a key. Check that yours does.

Before the page sends a token, the server must prove the key pinned at pairing, so a proxy that later points at another machine gets none.

## Troubleshooting

| What you see | Why, and what to do |
| --- | --- |
| The page says runnerbox can't start because of `config.json` | `config.json` is missing, unreachable or not as expected. Prepare the site again; don't edit `config.json` by hand. |
| `prepare.ts` says the archive isn't signed for the version | `--version` isn't the release's (no `v`), or the checkout isn't at its tag, so `release-keys.json` differs. |
| `prepare.ts` says `release-keys.json` has no keys | Releases from this repository aren't signed yet. Only a bundle you built and checked yourself should go out with `--unsigned-local-build`. |
| The relay answers the page with no `access-control-allow-origin` | `WEB_APP_ORIGINS` doesn't name the page's origin exactly, or the relay wasn't deployed again after it was set. |
| `wrangler deploy` fails on the route | The hostname already has a DNS record, or its zone isn't in the account. |
| The console shows a blocked script from `static.cloudflareinsights.com` | The site was prepared by an older release, or another edge feature that rewrites HTML is on for the hostname. Prepare the site again from a release with `no-transform` in its `_headers`, or turn that feature off for the hostname. |
| "Use the server's address alone: https://, or http:// to 127.0.0.1 or localhost on this machine, with nothing after the host." | The page pairs only with `https://`, or `http://` to `127.0.0.1` or `localhost`, with no user name or password and nothing after the host. So `serve` must answer at the root of its address, and a proxy can't put it under a path. Put `serve` behind HTTPS, as above. |
| Add environment can't reach the server | The address doesn't answer from this browser, or its certificate isn't trusted. Open `<address>/.well-known/runnerbox/environment` in the same browser: it should show the server's descriptor. |
| In place of Sign in, the page says the relay's sign-in settings don't match it | The relay's `RELAY_ISSUER` isn't the `--relay` address the site was prepared with, or `CLERK_PUBLISHABLE_KEY` belongs to another Clerk instance than `CLERK_FRONTEND_API`. Fix the relay's settings, or prepare the site again with the right `--relay`. |
| In place of Sign in, the page says the relay didn't answer | `/v1/config` took more than 10 seconds or didn't arrive. Check the relay is up, then press Try again. |
| A pairing is gone after a while | The browser cleared the site's storage, as Safari does after seven days without a visit, or the pairing went 30 days unused. Pair again. |
