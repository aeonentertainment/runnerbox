# The report

`runnerbox report` answers why a job is slow, whether a failure passed on retry, and how long jobs wait for a runner. It works on any repository whose Actions you can read, with no runner installed.

```bash
node runnerbox.js report                 # inside a clone: the GitHub repository it came from
node runnerbox.js report owner/name
node runnerbox.js report owner/name --since 30d
node runnerbox.js report owner/name --job test --offline
```

Without a name, `report` uses the clone's `origin` remote, or `upstream` when `origin` isn't on GitHub. `--repo owner/name` works too. It reads with `GITHUB_TOKEN`, or your `gh` login if that isn't set, which needs read access to the repository's Actions. With neither, it reads a public repository without a token, within GitHub's 60 requests an hour, which covers the newest runs only, and says how far back it got.

The report opens with up to three sentences: the job that used the most runner time, the job that most often failed and then passed on a retry of the same commit, and the job that waits longest for a runner, among jobs with at least 10 waits, when its typical wait is 30 seconds or more. A sentence the data doesn't support is left out, and after a sync that stopped early they speak only for the part read. Then a table, within 100 columns, of the ten jobs that used the most runner time: how often each ran, failed and passed on retry, its typical (median) and slow (P90) time, its typical wait, and its share of all runner time. The runner is a column only when jobs ran on more than one kind, and jobs that never got a runner only when some didn't. Workflows named after each pull request, as `PR #123`, are grouped as `PR #N`.

`--all` lists every job. `--wide` shows the full table instead, per runner type: queue P50 and P90, and what part of each job's time was waiting, which shows the quick jobs stuck behind long ones. `--markdown` prints the report as Markdown to paste into an issue, and `--redact` hashes its names as `summary` does, with `--wide` too but not `--job`. Colour appears only on a terminal, and never with `NO_COLOR` set. `--job` compares one job's steps across runner types, which shows where a slower runner spends its time. If two workflows use the same job name, add `--workflow`. `--by runner` groups by runner name without its trailing numbers instead of by label, which tells two launchers serving one label apart. On a host where `up` runs, the report also joins each job to the samples taken while it ran, and adds the median lowest memory available on the VM and host and the P90 of VM swap in use.

`runnerbox summary --repo owner/name` prints a week's markdown from the local logs, without calling GitHub: the jobs that used the most runner time, what `up` did (runners, failures, runners removed for memory or a new image, memory waits, image builds), and how close each install's machines came to running out. `--redact` replaces every repo, workflow, job, runner, install and kind name with a hash keyed by `summary.key` in the state directory. A name hashes the same every week, so summaries can be compared, but the hashes can't be checked against guessed names without the key.

`runnerbox serve` keeps history current by itself, for each repository its GitHub App is installed on and each you read with `report`, at most 20: once what was read in full is an hour old, and at once while it doesn't reach back 7 days. It reads with `report.env`'s token or its GitHub sign-in, whichever can see the repository, and stops where `report` does to leave the hourly limit to other tools. The app says how lately and how far back each was read, and fills in while one is being read. One sync of a repository runs at a time, whichever process starts it: `report` waits for one already running, and `serve` leaves a repository another process is reading until its next look.

To keep a weekly summary too, or history on a host without `serve`, enable the timer in [`deploy/`](../deploy): `systemctl --user enable --now runnerbox-report@owner__name.timer`, with `/` written as `__`. Each hour it syncs the last 2 days and writes a redacted 7-day summary to `~/.local/state/runnerbox/owner__name.summary.md`. It reads `GITHUB_TOKEN` from `~/.config/runnerbox/report.env`, which should be owner-only and hold a fine-grained token that can read the repository's Actions.

Flaky tests by name are in the [app](app.md), read from the logs of failed attempts that passed on retry. JUnit results aren't read yet.

Each job becomes one line in `~/.local/state/runnerbox/<owner>__<name>.ndjson`, or under `XDG_STATE_HOME` if that's set. Syncs resume where they stopped. Job and branch names can be private, so the log stays outside your checkout.

On a terminal the first answer comes within 30 seconds: `report` stops reading then and reports from the newest jobs, saying what that covers. Running it again reads on from where it stopped, and `--full` waits for everything. Without a terminal, as from a timer, a script or CI, it reads everything first. A report from part of the window, or from the log with `--offline`, speaks for "the jobs read so far" and says how far back they go, never for all of `--since`.

Syncing reads the newest runs first, four at once, with a progress line, and makes at least one GitHub request per run, so a busy repository can take a while. Ctrl-C stops it and reports on what it read so far, saying how far back that goes. It stops by itself with 1,000 requests left in the hourly limit, or 20% where the limit is small, as for some tokens and for no token, because that limit is shared with everything else using the same account. Run it again to continue: it skips every run already in the log, so nothing is left out. It also looks through the day before the window, and reads the runs from it that changed since the window began, such as a rerun of one created just before, so a later sync doesn't miss them.
