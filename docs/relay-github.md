# The relay's GitHub App

Optional. A relay set up as in [connect-setup.md](connect-setup.md) can also serve the GitHub App that `runnerbox serve` signs in through. It forwards the App's runner and pull request events to linked machines that proved they may see them. Without these values the GitHub routes answer 404 and servers poll GitHub as before.

The relay never keeps an event, and logs only counts. A server sends its GitHub user token with each subscription; the relay uses it to ask api.github.com in that request and drops it. It can't tell which App issued a token, so any GitHub token that passes the check is accepted. [threat-model.md](threat-model.md) has the controls.

## 1. The App

In the App's settings on GitHub:

1. Note its slug, the last part of `github.com/apps/<slug>`. It's `GITHUB_APP_SLUG`. Servers use the relay's GitHub routes only when this matches the App they sign in through.
2. Under **Permissions**, organization permissions, give **Self-hosted runners** read and write. Servers need it to register runners, and the relay needs it to check that a user subscribing to runner events is an org admin. Every org owner has to accept the new permission before their org's members can subscribe; until then the relay answers `app_missing_permission`.
3. Under **Webhook**, turn it on:
   - **Webhook URL**: `https://relay.example.com/v1/github/events`, with your relay's address.
   - **Secret**: a long random value, such as the output of `openssl rand -hex 32`. Keep it for the next step.
4. Under **Subscribe to events**, tick **Workflow job** and **Pull request**, and nothing else. The relay forwards `workflow_job` (queued, in progress, completed) and `pull_request` (opened, reopened, synchronize, ready for review, closed), and answers anything else without reading it.

## 2. The relay

```bash
cd infra/relay
# in wrangler.toml [vars]: GITHUB_APP_SLUG = "<the slug>"
wrangler secret put GITHUB_WEBHOOK_SECRET     # the secret from step 1
wrangler d1 migrations apply runnerbox-relay --remote
wrangler deploy
curl https://relay.example.com/v1/config      # should end with "githubApp":{"slug":"<the slug>","events":true}
```

| Value | Where | Secret |
| --- | --- | --- |
| `GITHUB_APP_SLUG` | `[vars]` | No; clients get it from `/v1/config` |
| `GITHUB_WEBHOOK_SECRET` | `wrangler secret put` | Yes: with it, anyone can send the relay events that look like GitHub's |

## 3. Check it

In the App's settings, **Advanced** lists recent deliveries. A delivery the relay took answers 202 with `{"outcome":"accepted","environments":<n>}`; one it doesn't forward answers 202 with `ignored`. A 401 means the secret on GitHub and in the Worker differ.

## Limits

- A delivery body is read up to 1 MB, and each delivery ID is taken once, kept 10 minutes. A manual redelivery from GitHub reuses its ID, so it's dropped; servers catch up by polling.
- Only events someone subscribed to count against a limit: runner events at most 1,200 a minute per installation, pull request events 120 a minute per repository. Each event goes to at most 40 machines, those that subscribed first. The limits count in fixed one-minute windows, so a burst across a window's edge can reach twice the limit.
- A machine subscribes at most 10 times a minute, to at most 10 installations and 20 repositories. A subscription lasts 24 hours and servers renew it daily. Unlinking deletes them.
- Access is checked when a machine subscribes or renews, not per event. A user who loses admin or push access keeps getting that installation's or repository's events until the subscription expires, up to 24 hours later.
- A user with more than 100 installations of the App can't subscribe to those past the first 100.

## Rotating the webhook secret

Set a new secret on GitHub and in the Worker (`wrangler secret put GITHUB_WEBHOOK_SECRET`) one right after the other. Deliveries in between fail with 401 and aren't retried; servers catch up by polling.
