# Runners on a Mac

A Linux VM can't sign a Mac app. A host install runs jobs on the Mac itself, with no VM or container around them, so it protects much less. Read [what it gives up](threat-model.md#jobs-on-the-hosts-own-os) first, and only give it workflows you'd run on that Mac by hand.

```bash
node runnerbox.js host render --config mac.json --out ~/.local/share/runnerbox/mac
sudo ~/.local/share/runnerbox/mac/setup.sh
node runnerbox.js up --config mac.json
```

Copy [`runnerbox.host.example.json`](../runnerbox.host.example.json) to start. It needs a Mac with Apple silicon. `render` only writes files. Read `setup.sh` and `run-job` before you run setup, because both run as root. Setup creates the job user, removes other accounts' access to your home folder, installs `run-job` and the files it reads under `/usr/local/libexec/runnerbox/<name>`, downloads the runner and checks its sha256, and adds one sudoers rule that lets you run `run-job` as root without a password. Run `render` and setup again after you change the config or update runnerbox.

To run it as a service, use [`deploy/io.runnerbox.plist`](../deploy/io.runnerbox.plist). It runs while you're logged in, and stopping it drains like any other `up`.

A host config has `host` in place of `vm`, and its one runner has no `image`, `limits` or `docker`:

- `host.user` is an account that exists only to run jobs. It's a standard user, hidden from the login window, with a password nobody knows. Each install needs its own, since every job wipes it: setup and `run-job` refuse one another install already uses. `run-job` also won't start while another `run-job` is still running as that account; one that was killed outright stops counting, even if its job runs on.
- `memoryFloor.hostMiB` works as above. On a Mac it counts free, inactive and speculative memory.
- `runners` holds one kind with one slot, because cleanup removes everything the job user has.
- `allowedWorkflows`, optional, lists the only workflows whose jobs may run here. Each entry is matched against the job's workflow ref, such as `owner/name/.github/workflows/release.yml@refs/tags/v1.2.3`, and `*` matches any run of characters. Any other job fails before its first step, with none of its steps run. On GitHub it shows as failed with no log and no message, because the runner is stopped before it can send either. For a job in a reusable workflow, the ref is the workflow that called it. Without the list, every job that asks for the label runs on your Mac.

For each job, `run-job` loads a packet filter that binds only the job user, kills that user's processes, deletes its files, unpacks a fresh runner into an empty home, and runs the job with a clean environment. It cleans up the same way when the job ends. The filter drops the job's TCP and UDP to private, CGNAT and link-local addresses, and all its IPv6 outside loopback. On loopback it drops the job's traffic to every port another account is listening on, and looks for new ones every 5 seconds, so a job can reach its own local services but not yours. pf can't see Unix sockets, so every socket in `/tmp`, `/var/tmp` or `/Users/Shared` that isn't the job user's and that others may write to, root's included, gets an ACL that denies the job user, and root looks again 5 seconds after each search ends. A job doesn't start if `lsof` fails, if a socket can't be denied, or if pf's main rules don't evaluate runnerbox's anchor, as Apple's `/etc/pf.conf` does. A host install can't set `allowPublicRepos`.

Jobs use the tools already on the Mac, read-only: Xcode's command line tools and whatever is in `/opt/homebrew/bin` and `/usr/local/bin`. They can't install with Homebrew or use `sudo`. Each job starts with an empty home, so it downloads its dependencies again, and the first run of a tool there can take several seconds longer. There are no samples for a host install, so reports show its jobs without machine columns.
