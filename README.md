# runnerbox

**See what's slow and flaky in your GitHub Actions. Then run it on a machine you own.**

![Speed and cost in the runnerbox app: what CI cost, where the time goes, and when jobs wait for a runner](docs/images/speed.png)

```bash
curl -fsSLO https://github.com/aeonentertainment/runnerbox/releases/download/v0.2.0-nightly.20261223.74/runnerbox.js
node runnerbox.js report --repo owner/name
```

That reads your repository's Actions history with your `gh` login and answers: which job is slow, which failures passed on retry, and how long jobs wait for a runner. It only reads, and nothing is sent anywhere but GitHub. [More about the report](docs/report.md).

## What it does

- **Explains your CI.** Every run with its cause in plain words: your code, a flaky test, or a machine that ran out of memory.
- **Runs it on your hardware.** A mini PC or a spare Mac takes your jobs. Each gets a fresh container inside a firewalled VM, or a VM of its own, and is thrown away after.
- **Reviews pull requests.** On your machine, through the Claude subscription you already have. No per-seat or per-review price.
- **Answers questions.** Ask an agent about any failure, beside its log and memory chart. Or point your own agent at it over MCP.

![A pull request review in the app, with a finding beside the diff](docs/images/review.png)

## Pick a start

| You want | You need | Guide |
| --- | --- | --- |
| To see why CI is slow | A repository | [The report](docs/report.md) |
| AI reviews on your pull requests | A machine that stays on, Claude Code | [Reviews](docs/reviews.md) |
| Linux jobs on your own machine | An Ubuntu box with KVM | [Linux runners](docs/linux-runners.md) |
| macOS jobs on your own Mac | A Mac with Apple silicon | [Mac runners](docs/mac-runners.md) |

Moving a job is one line, and one repository variable moves it back:

```yaml
runs-on: ${{ vars.LINUX_RUNNER || 'ubuntu-24.04' }}
```

## Install

`runnerbox.js` is one file with its dependencies included. It needs [Node 22.19 or newer](https://nodejs.org/en/download); Ubuntu's own `nodejs` package is too old. To check a download first, get `runnerbox.js.sha256` from the same [release](https://github.com/aeonentertainment/runnerbox/releases) and run `sha256sum -c runnerbox.js.sha256`.

The [app](docs/app.md) is a signed dmg for Mac, on the same release.

## Is it safe?

Self-hosted runners usually aren't: jobs share a machine, and what one leaves behind the next one finds. runnerbox is built around that problem.

- The token that registers runners stays on the host. A job only gets a registration that works once.
- On Linux, jobs can't reach your host, your network or your tailnet.
- Public repositories are refused by default, because anyone can open a pull request on one.
- No account and no telemetry.

The [threat model](docs/threat-model.md) lists every control and says honestly which are tested. Jobs on a Mac's own OS get [much less protection](docs/threat-model.md#jobs-on-the-hosts-own-os). Found a hole? [Tell us privately](SECURITY.md).

## Status

Early, and used daily. Since November 2026 the Linux launcher has run over 15,000 real jobs on its maintainer's one machine. Others have barely tried it, there's no stable release yet, and configs can still change between nightlies. A VM for each job and jobs on a Mac are newer: each has passed one real test. Start with a repository whose CI you can afford to lose for an hour.

## More

[The app](docs/app.md) · [Agents, monitors and alerts](docs/agents.md) · [What it records](docs/analytics.md) · [Releases](docs/release.md) · [Hosting the web app](docs/web-setup.md) · [Connect](docs/connect-setup.md) · [Contributing](CONTRIBUTING.md)

[MIT](LICENSE)
