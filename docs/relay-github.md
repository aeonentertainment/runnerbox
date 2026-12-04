# The relay's GitHub App

Optional. A relay set up as in [connect-setup.md](connect-setup.md) can also serve the GitHub App that `runnerbox serve` signs in through, in two parts you can set up separately:

- **Events.** The relay forwards the App's runner and pull request events to linked machines that proved they may see them. It needs a webhook secret.
- **Bot passes.** The relay holds the App's private key and gives a linked machine a short-lived token for one repository its user can push to, so reviews and statuses post as the App. It needs the App's client ID and private key.

Without a part's values its routes answer 404, and servers fall back to what they did before.

The relay never keeps an event, and logs only counts. A server sends its GitHub user token with each subscription and each pass, and only when its owner allowed it for that link (`runnerbox link --relay-checks-github`); the relay uses it to ask api.github.com in that request and drops it. It can't tell which App issued a token, so any GitHub token that passes the check is accepted. [threat-model.md](threat-model.md) has the controls.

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
curl https://relay.example.com/v1/config      # should end with "githubApp":{"slug":"<the slug>","events":true,"pass":false}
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
- A machine subscribes at most 10 times a minute, to at most 10 installations and 20 repositories. A subscription lasts 24 hours, and servers renew it with 12 hours left. Unlinking deletes them.
- A server subscribes to pull request events for the repositories it reviews, and to runner events for the installations its runner pools serve, which it finds through its own GitHub sign-in. A runner event is only a trigger: the server's runner queue looks at GitHub as its poll would, so a pool hears of a queued job within seconds instead of at the next poll.
- Access is checked when a machine subscribes or renews, not per event. A user who loses admin or push access keeps getting that installation's or repository's events until the subscription expires, up to 24 hours later.
- A user with more than 100 installations of the App can't subscribe to those past the first 100.

## Rotating the webhook secret

Set a new secret on GitHub and in the Worker (`wrangler secret put GITHUB_WEBHOOK_SECRET`) one right after the other. Deliveries in between fail with 401 and aren't retried; servers catch up by polling.

## Bot passes

A pass is an installation token for one repository, with only **Pull requests** and **Commit statuses** write, which GitHub ends after an hour. The relay hands one out only to a linked machine whose user's GitHub token can push to that repository, and not for one that's archived or disabled. Read access isn't enough: anyone can read a public repository the App is installed on.

A server asks for one only when its owner allowed it for the link, and only once `/v1/config` says `"pass":true` for the App it signs in through. It posts a review's comment, its findings and its status with the pass and reads everything with the owner's sign-in. It reads at most 16 KB of the answer, and of `/v1/config`, which it keeps for 5 minutes, and keeps a pass in memory only, for no more than an hour whatever `expiresAt` says. A status never waits for a pass: without one in hand, it goes out under the owner's sign-in while one is asked for. A status is set again only when what it says changes, so one first set under the owner's sign-in stays under it until its state changes; don't pin a branch rule's required check to the App as its source. Whether GitHub applies that pin to commit statuses at all hasn't been checked. When no pass comes, or GitHub refuses one, it posts under the owner's sign-in and the review says why, except that a summary the App already holds on a pull request is never replaced under the owner's name while passes fail: that comment waits for the next pass. Turning the relay's GitHub access off, or unlinking, moves posting back to the owner's sign-in on purpose, the App's summaries included.

So anyone with push access to a repository can get a pass and post a review or set any commit status under the App's name. A required status check pinned to this App is not proof that RunnerBox reviewed the commit; it's exactly as strong as "someone with push access set it".

The App's private key can act as the App on every installation, with every permission the App holds, not only the two a pass asks for. Before making one, check who has installed the App and what it's allowed, and keep the key like the relay's signing key.

1. In the App's settings, under **Permissions**, repository permissions, give **Pull requests** and **Commit statuses** read and write. Owners of existing installations have to accept the new permission; until they do, a pass for their repositories answers `app_missing_permission`.
2. Note the App's **Client ID** on its settings page. It's `GITHUB_APP_CLIENT_ID`.
3. Under **Private keys**, generate one. GitHub downloads it in PKCS#1, and Web Crypto takes only PKCS#8, so convert it, store it and delete both files:

   ```bash
   openssl pkcs8 -topk8 -nocrypt -in app.pem -out app.pk8.pem
   cd infra/relay
   # in wrangler.toml [vars]: GITHUB_APP_CLIENT_ID = "<the client ID>"
   wrangler secret put GITHUB_APP_PRIVATE_KEY < ../../app.pk8.pem
   rm ../../app.pem ../../app.pk8.pem
   wrangler deploy
   curl https://relay.example.com/v1/config    # "pass":true
   ```

| Value | Where | Secret |
| --- | --- | --- |
| `GITHUB_APP_CLIENT_ID` | `[vars]` | No |
| `GITHUB_APP_PRIVATE_KEY` | `wrangler secret put`, PKCS#8 PEM | Yes: it acts as the App everywhere it's installed |

Limits: an account gets at most 30 passes a minute, and a repository 10, counted only for requests that proved push access. The windows are fixed, so a burst across a minute's edge can reach twice either limit. A server keeps a pass until shortly before it ends, so normal use is about one an hour per repository per machine.

To rotate the key, generate a new one on GitHub, store it the same way, deploy, then delete the old one on GitHub. A relay whose key GitHub refuses answers `app_key_invalid`.
