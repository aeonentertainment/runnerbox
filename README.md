# runnerbox

**See what's slow and flaky in your GitHub Actions. Then run it on a machine you own.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/report-dark.svg">
  <img alt="runnerbox report reads a week of a repository's CI, then says which job used the most runner time, which looks flaky and which waits longest for a runner, above a table of the jobs that used the most runner time" src="docs/images/report-light.svg">
</picture>

```bash
curl -fsSLO https://github.com/aeonentertainment/runnerbox/releases/download/v0.2.0-nightly.20261225.78/runnerbox.js
node runnerbox.js report owner/name   # in the terminal
node runnerbox.js open owner/name     # the same in your browser, with every run behind it
```

Both read your repository's Actions history with your `gh` login and answer: which job is slow, which failures passed on retry, and how long jobs wait for a runner. They only read, and nothing is sent anywhere but GitHub. [More about the report](docs/report.md).

![Home in the runnerbox app, on a check that fails in its own code: it's blocking your pull request #42, its last 26 runs as bars with the failures in red, why the code is at fault, the expected and received values, and the failing lines of the test log](docs/images/home.png)

## What it does

- **Explains your CI.** Every failure with its likely cause in plain words: your code, a test that passed on retry, or a machine that ran out of memory.
- **Runs it on your hardware.** On a Linux box each job gets a fresh container inside a firewalled VM, or a VM of its own, thrown away after. A Mac runs macOS jobs as a separate user, wiped after each one.
- **Reviews pull requests.** Run from your machine through the Claude subscription you already have, with no per-seat or per-review price. Or on [a model you run yourself](docs/local-models.md#reviews): free, and your code goes only to that model. In an early test on ten past pull requests Gemma 4 found 3 of 12 known bugs, so it lists what it finds and never says a change is safe to merge.
- **Answers questions.** Ask an agent about any failure, beside the log and memory readings it has, on Claude, Codex or a [model on your own hardware](docs/local-models.md). Or point your own agent at it over MCP.

![A pull request review in the runnerbox app: the diff of src/queue.ts with each finding under its line, and the one to fix before merging open at line 10, with the case that shows it, a suggested fix, and Copy prompt, Ask the agent and Not a problem](docs/images/review.png)

## Pick a start

| You want | You need | Guide |
| --- | --- | --- |
| To see why CI is slow | A repository | [The report](docs/report.md) |
| AI reviews on your pull requests | A machine that stays on, with Claude Code or a local model | [Reviews](docs/reviews.md) |
| Linux jobs on your own machine | An Ubuntu box with KVM, and `runnerbox init` | [Linux runners](docs/linux-runners.md) |
| macOS jobs on your own Mac | A Mac with Apple silicon | [Mac runners](docs/mac-runners.md) |

Moving a job is one line, and one repository variable moves it back:

```yaml
runs-on: ${{ vars.LINUX_RUNNER || 'ubuntu-24.04' }}
```

## Install

`runnerbox.js` is one file with its dependencies included. It needs [Node 22.19 or newer](https://nodejs.org/en/download); the `nodejs` package on Ubuntu 24.04 is too old. To check a download first, get `runnerbox.js.sha256` from the same [release](https://github.com/aeonentertainment/runnerbox/releases) and run `sha256sum -c runnerbox.js.sha256`. That shows the file is whole. A nightly's or stable's signature shows who built it: see [checking a release](docs/release.md#checking-a-release-you-download).

The [app](docs/app.md) is a signed dmg for Mac, on the same release.

## Is it safe?

Self-hosted runners usually aren't: jobs share a machine, and what one leaves behind the next one finds. runnerbox is built around that problem.

- The token that registers runners stays on the host. A job only gets a registration that works once.
- On Linux, a firewall keeps jobs off your private network and tailnet, though they can still look up names on it through the host's DNS. The internet stays reachable, so a job can still send out anything it can read.
- Public repositories are refused by default, because anyone can open a pull request on one.
- No runnerbox account and no telemetry.

The [threat model](docs/threat-model.md) lists every control and says honestly which are tested. Jobs on a Mac's own OS get [much less protection](docs/threat-model.md#jobs-on-the-hosts-own-os). Found a hole? [Tell us privately](SECURITY.md).

## Status

Early, and used daily. Since November 2026 the Linux launcher has run over 15,000 real jobs on its maintainer's one machine. Others have barely tried it, there's no stable release yet, and configs can still change between nightlies. A VM for each job and jobs on a Mac are newer: each has passed one real test. Start with a repository whose CI you can afford to lose for an hour.

## More

[The app](docs/app.md) · [Agents, monitors and alerts](docs/agents.md) · [What it records](docs/analytics.md) · [Releases](docs/release.md) · [Hosting the web app](docs/web-setup.md) · [Connect](docs/connect-setup.md) · [Contributing](CONTRIBUTING.md)

[MIT](LICENSE)
