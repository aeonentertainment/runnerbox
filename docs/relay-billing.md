# Selling plans on your relay

Optional. A relay set up as in [connect-setup.md](connect-setup.md) holds 3 links per owner. This guide takes you from there to paid plans that raise that cap, and covers protecting your Cloudflare account from accounts made to fill it.

- Plans live in Clerk Billing, separately for people and for organizations. A person's plan raises only their own cap, an organization's only its own.
- The relay asks Clerk for an owner's plans only when a new link would pass the free cap. Owners under it never wait on Clerk.
- A lapsed plan never takes a linked machine away. It only stops new links past the free cap.
- Billing is optional. A relay without `PLAN_LINK_LIMITS` behaves as before and never asks Clerk about plans.
- The relay tells a signed-in client how many links an owner holds and the cap a new one would be held to (`GET /v1/link-usage`), for the person's own account or an organization they belong to, and, with `PLANS_URL`, where plans are sold. The apps show it as a meter per owner, and point an owner at its cap to plans ([6. Where people pay](#6-where-people-pay)).

[Link limits](connect-setup.md#link-limits) says what each relay setting does and how it fails. This guide doesn't repeat it.

Every value that looks like `example.com`, `plus`, `crew`, a price or `<...>` is a placeholder for your own.

## What you need

- A relay deployed as [connect-setup.md](connect-setup.md) describes, with `CLERK_SECRET_KEY` set ([The secret key](connect-setup.md#the-secret-key)), and [Clerk's webhook](connect-setup.md#clerks-webhook) if you want to remove accounts' machines by deleting them in Clerk.
- If you sell plans to organizations, the relay set up for them as [Organizations](connect-setup.md#organizations-optional) describes.
- Clerk's CLI, signed in to the account that owns the application. The CLI changes billing settings through Clerk's Platform API, which takes that sign-in and not the instance's secret key:

  ```bash
  alias clerk='pnpm dlx clerk@<version>'
  clerk auth login
  ```

- For production, a Stripe account of your own (step 1).

`wrangler` is as in [the relay README](../infra/relay/README.md#tools). `<app id>` is the application's ID in Clerk, `app_…`.

## 1. Try it on the development instance first

A development instance takes payments through Clerk's development gateway, a shared Stripe test account, so the whole flow runs with Stripe's test cards and no Stripe account of your own. Do steps 2 to 7 there first, with `--instance dev`, then again on production with `--instance prod`.

To see the relay's side, run a relay whose Clerk values are the development instance's: a second relay, set up as connect-setup describes, with its own Worker name, D1 database and hostname. A development instance allows fewer users and fewer Backend API requests than production, which is fine for a test.

Production takes payments through your own Stripe account, which you connect in the Clerk dashboard, under Billing, Settings. A Stripe account made for a development instance can't be used for production; production needs a separate one.

## 2. Turn billing on

```bash
clerk enable billing --for users,orgs --app <app id> --instance dev --dry-run
clerk enable billing --for users,orgs --app <app id> --instance dev
```

`--for` takes `users`, `orgs` or both, and defaults to both. Billing makes a default free plan for each kind it's on for, and Clerk keeps everyone without a paid plan on it.

- `--for orgs` also turns Organizations on if they're off. Check that Membership required is still off afterwards, as [Turn on Organizations](connect-setup.md#turn-on-organizations-keeping-personal-accounts) shows, or personal links break.
- After billing is on, the command offers to install Clerk's `clerk-billing` agent skill. With `--yes`, or without a terminal, it installs it into your home directory without asking. `--no-skills` skips it.

## 3. Create the plans

Pull the instance's billing settings into a file:

```bash
clerk config pull --keys billing --app <app id> --instance dev --output billing.json
```

`billing.plans` is an object with one entry per plan, keyed by its slug. Add your paid plans, one for people and one for organizations, beside the free plans already there:

```json
{
  "billing": {
    "plans": {
      "plus": {
        "name": "Plus",
        "payer_type": "user",
        "amount": 500,
        "annual_monthly_amount": 400,
        "currency": "usd",
        "is_recurring": true,
        "publicly_visible": true,
        "features": []
      },
      "crew": {
        "name": "Crew",
        "payer_type": "org",
        "amount": 2000,
        "annual_monthly_amount": 1600,
        "currency": "usd",
        "is_recurring": true,
        "publicly_visible": true,
        "features": ["<each feature of the free organization plan: step 4>"]
      }
    }
  }
}
```

A patch merges into what's there, so a file holding only the new plans, as above, is enough. The free plans in the pulled file show how your instance writes a plan. Where they differ from this example, follow them; `clerk config schema --keys billing --app <app id>` lists every field. Then preview the change, and apply it:

```bash
clerk config patch --file billing.json --app <app id> --instance dev --dry-run
clerk config patch --file billing.json --app <app id> --instance dev
```

- Amounts are in cents: `500` is $5.00 a month.
- The yearly price is given as a monthly amount, in whole cents (`annual_monthly_amount`). `400` is $48 a year. Pick yearly prices that divide by 12 into whole cents.
- The slug is what the relay matches. Clerk keeps people's plans and organizations' plans apart, and so does the relay: `user:plus` and `org:crew` are separate entries in step 5.
- A free trial doesn't raise the cap ([Paid plans](connect-setup.md#paid-plans-optional) says why), so a trial on one of these plans gives nothing at the relay until it's paid.
- You can also make plans in the Clerk dashboard, under Billing, Subscription plans, in the Plans for Users or Plans for Organizations tab.

## 4. Give every paid organization plan the free plan's features

Once billing is on, Clerk refuses an organization member a custom permission unless the organization's plan includes the feature that permission belongs to, even when their role grants it. The default free organization plan gets a feature for each custom permission the instance already has. A new paid plan starts with none. So a member of an organization that pays for `crew` loses every custom permission they had on the free plan, unless `crew` carries the same features.

For each paid organization plan, attach every feature the free organization plan has. To check, pull the settings again and compare the `features` of every organization plan:

```bash
clerk config pull --keys billing --app <app id> --instance dev --output billing.json
jq '.billing.plans | to_entries[] | select(.value.payer_type == "org") | {slug: .key, features: .value.features}' billing.json
```

Every paid plan should list at least the free plan's features. In the dashboard, the same list is in each plan's Features section.

The relay itself reads only Clerk's roles, `org:admin` or not, and no custom permission. What this protects is anything else on the same Clerk instance that checks one. An instance with no custom permissions has nothing to carry over.

## 5. Tell the relay

In `infra/relay/wrangler.toml`'s `[vars]`, name each paid plan's slug and the links it holds, and set the ceiling on free links at the same time:

```toml
PLAN_LINK_LIMITS = "user:plus=10,org:crew=25"
FREE_LINK_CEILING = "500"
```

Then, from `infra/relay`, apply the migrations before the deploy. The relay reads the `link_limits` table on every link, so a Worker deployed before its migration fails those requests:

```bash
wrangler d1 migrations apply runnerbox-relay --remote
wrangler deploy
```

[Paid plans](connect-setup.md#paid-plans-optional) has the format and what a bad value does. [A ceiling on free links](connect-setup.md#a-ceiling-on-free-links-optional) explains the ceiling and how to pick its number: it's the backstop against many free accounts together filling your Cloudflare account, and selling plans usually means opening sign-ups. Name `org:` plans only where billing is on for organizations; the relay asks Clerk only for the kinds `PLAN_LINK_LIMITS` names.

`CLERK_SECRET_KEY` must be the key of the instance the plans are on: the development instance's for a test relay, production's for the real one.

## 6. Where people pay

Signed in, Settings, Environments shows how many environments each owner has linked against its cap: the person's own account, each organization in the list, and, on the hosted page, the organization active in Clerk. An owner at its cap gets an alert that says to unlink one, or, when a plan would raise the cap, to choose one; one past its cap, as after a plan lapses, is told how many it holds and how many to unlink, and a cap of 0 says the owner may link none.

Where the plans are depends on the app:

- **The hosted web app** ([web-setup.md](web-setup.md)) uses Clerk's own windows. The plans button opens the account window on its Billing tab for the person's own plan. For an organization, it makes that organization Clerk's active one and opens its window on the Billing tab, only for someone whose membership there has `org:sys_billing:manage`; anyone else is told to ask whoever manages its billing. Clerk's checkout runs there, with Stripe. The section's header also has Clerk's organization switcher and an Account button.
- **The desktop app** opens `PLANS_URL` in the system browser, when the relay names one.

If you run the hosted app, point `PLANS_URL` at its Settings, Environments page, where the plans buttons are, in `[vars]`, and deploy again:

```toml
PLANS_URL = "https://app.example.com/settings/connections"
```

`/v1/config` then names it as `plansUrl`, so the desktop app can point an owner at its cap there. It must be an https URL with no username or password; anything else stops every request and the scheduled cleanup, as a bad `PLAN_LINK_LIMITS` does. Unset, `/v1/config` names none.

`GET /v1/link-usage` answers for the person's own account, or with `?org=<id>` for an organization they belong to: `used`, the links it holds; `limit`, the cap a new link would be held to, or `null` when Clerk didn't answer just then; and `plansUpTo`, the most a plan for that kind of owner gives, only when that's above `limit` and the owner has no `link_limits` row. With `PLAN_LINK_LIMITS` set, a request costs one plan lookup, on budgets apart from the ones links use: 6 a minute per owner, shared by its members, and 100 every 10 seconds in all. A person's own usage spends nothing a link needs. An organization's also costs a membership lookup, as every organization route does, and that comes from the 300 every 10 seconds a link's plan lookup uses, at most 120 a minute per person. The apps ask once per owner each time they load or sign in, when that owner's meter first shows, and once more for an owner when a Clerk window opened from the hosted page (its plans button, or Account for the person's own) closes, since a plan may have changed there. They never ask on a timer, on Add or when the list refreshes, since only `runnerbox link` and `unlink` on a machine change the count. A member asking over and over blanks the meter for the organization's other members for up to a minute, though never their links.

## 7. Check it works

On the development instance, with a relay pointed at it:

1. Sign in as a test user and link three machines. A fourth gets `link_limit_reached` with `"maxLinks": 3`.
2. Put the user on `plus`: in the hosted app, Settings, Environments, See plans, then pay with one of [Stripe's test cards](https://docs.stripe.com/testing). Without the hosted app, do it from the Clerk dashboard: Billing, Subscription activity, the user, then Change plan on their subscription item.
3. Link the fourth machine again. It links, and the cap is now 10.
4. Cancel the plan. Until the period it was paid for ends, it still counts. After that, Clerk ends it: every linked machine stays and relinks, and a new one past 3 is refused with `link_limit_reached`.

To see what the relay sees, ask Clerk for the user's subscription with the instance's secret key. The relay counts a plan whose item is `active`, or `canceled` until its period ends:

```bash
read -rs CLERK_KEY && export CLERK_KEY     # paste the sk_test_ key, then Enter
curl -s -H "Authorization: Bearer $CLERK_KEY" https://api.clerk.com/v1/users/<user id>/billing/subscription \
  | jq '.subscription_items[] | {status, is_free_trial, plan: .plan.slug}'
unset CLERK_KEY
```

An organization's is at `/v1/organizations/<org id>/billing/subscription`.

While you test, `wrangler tail` shows a line when a lookup fails, `{"planLookupFailed":"<reason>"}`:

| Reason | Meaning |
| --- | --- |
| `timeout` | Clerk didn't answer within 5 seconds. |
| `unreachable` | The request didn't reach Clerk. |
| `status_<code>` | Clerk answered with that HTTP status. `status_401` means it refused `CLERK_SECRET_KEY`. |
| `invalid_answer` | Clerk's answer wasn't the subscription the relay expects. |

A refused link with no such line means the lookup worked and found no plan that counts: the slug in `PLAN_LINK_LIMITS` doesn't match, the plan is for the other kind, its item is `past_due` or a free trial, or the owner's 10 lookups a minute or the relay's shared budget were spent, which the relay doesn't log.

## What Clerk Billing doesn't do

From Clerk's documentation, as this was written. Check it again before you rely on it.

- Clerk charges 0.7% of each transaction, on top of Stripe's own fees.
- It charges in US dollars only, whatever your Stripe account's currency.
- It doesn't collect sales tax or VAT, and it isn't a merchant of record. You are the seller.
- It doesn't make refunds. You make them in Stripe, and Clerk's revenue figures don't show them.
- A payment that needs a 3D Secure challenge fails, since Clerk can't ask for it. That's most likely with cards from the UK and the EU, and at renewals, which run without the payer present.
- An upgrade applies at once. A downgrade or a cancellation applies at the end of the period already paid for.
- It isn't available in some countries; Clerk's Billing overview lists them.

## Protecting your account from abuse

Every link is a tunnel and a DNS record in your Cloudflare account. Selling plans means letting strangers sign up, so set these before you do:

| Risk | Control | Where it's set |
| --- | --- | --- |
| Bots signing up in bulk | Challenge suspicious sign-ups (on by default on new applications) | Clerk dashboard, Protect, Protections |
| Throwaway inboxes | Block disposable email addresses (off by default) | Clerk dashboard, Protect, Protections |
| Many accounts from one inbox, such as `name+1@example.com` | Block email subaddresses (off by default) | Clerk dashboard, Protect, Protections |
| One account making many organizations, each with 3 more links | One organization per user, or none ([Limit who creates organizations](connect-setup.md#limit-who-creates-organizations)) | Clerk dashboard, Organizations settings |
| One owner holding many tunnels | The free cap of 3 links | Relay, always on |
| One owner linking and unlinking in a loop | 20 links a day per owner, and 10 failed links in 10 minutes | Relay, always on |
| Many free accounts together filling your Cloudflare account | `FREE_LINK_CEILING` | Relay, `[vars]` |
| One owner you don't trust | A `link_limits` row of 0 | Relay, D1 |
| Tunnels left behind by machines that are off | Idle tunnel cleanup ([Reclaiming idle tunnels](connect-setup.md#reclaiming-idle-tunnels)), `off` by default | Relay, `RELAY_TUNNEL_CLEANUP_MODE` in `[vars]` |

## Removing a bad account

What each step in Clerk does at the relay:

- **Ban the user** (Clerk dashboard, Users). Clerk revokes their Clerk sessions and refuses their sign-ins, but the relay hears nothing of it. Their machines stay linked and keep their tunnels, and a machine that loses its tunnel gets a new one, which needs no sign-in. An OAuth access token they already hold still works at the relay until it expires, since the relay checks only its signature, its client and its expiry. Connect sessions they opened on machines last until those expire, up to an hour.
- **Delete the user.** With [Clerk's webhook](connect-setup.md#clerks-webhook) set up, once Clerk's Backend API confirms they're gone, the relay unlinks their own machines and releases their tunnels and DNS records. Machines they linked to an organization stay the organization's. Without the webhook, deleting them in Clerk changes nothing at the relay.
- **Delete the organization.** The same, for the organization's machines, with the webhook.
- **Set their cap to 0.** No new links, and nothing removed: machines already linked keep relinking. From `infra/relay`:

  ```bash
  wrangler d1 execute runnerbox-relay --remote --command "INSERT OR REPLACE INTO link_limits (owner_id, max_links) VALUES ('<user_ or org_ id>', 0)"
  ```
