# runnerbox

Throwaway GitHub Actions runners on your own hardware, with job tracking that shows what's slow, flaky or broken.

**Status: early.** `runnerbox report` works today. Jobs on a Mac's own OS have passed a first real test on one Mac. `runnerbox up` has passed one real test, three jobs on a test repository. VM setup is scripted, and CI builds the VM on a clean machine. A VM for each job has passed one real test too, four jobs on a test repository. Don't point real CI at this yet.

## What it will do

- Run each job in a fresh container, inside a firewalled VM on a machine you own. Or give each job a VM of its own.
- Run macOS jobs on a Mac's own OS, as a separate user that's wiped after every job, for work a Linux VM can't do.
- Mint a single-use registration for each job on the host, so the VM holds no credential that outlives a job.
- Record every job as one line of NDJSON in a local file. No server needed. OTLP export is optional.
- Answer four questions: why was this job slow, is this test flaky, was this failure infrastructure or code, and what are we saving.

## Install

Download `runnerbox.js` and `runnerbox.js.sha256` from a [release](https://github.com/aeonentertainment/runnerbox/releases), check it with `sha256sum -c runnerbox.js.sha256`, and run it with Node 22.19 or newer. It's one file with its dependencies included, so there's nothing to install. `node runnerbox.js --version` prints its version and the repository it was released from.

To run from a checkout instead, use `pnpm install` and `pnpm runnerbox`. That needs a Node that can run TypeScript directly. Some distro builds, such as Ubuntu's `nodejs` package, can't, so get Node from nodejs.org or a version manager.

## Job history

`runnerbox report` needs read access to the repository's Actions. It uses `GITHUB_TOKEN`, or your `gh` login if that isn't set.

```bash
node runnerbox.js report --repo owner/name
node runnerbox.js report --repo owner/name --since 30d
node runnerbox.js report --repo owner/name --job test --offline
```

The first command summarizes each job per runner type: runs, failures, failures that passed on retry, jobs that never got a runner, how long jobs took and queued, and what part of that time was waiting, which shows the quick jobs stuck behind long ones. `--job` compares one job's steps across runner types, which shows where a slower runner spends its time. If two workflows use the same job name, add `--workflow`. `--by runner` groups by runner name without its trailing numbers instead of by label, which tells two launchers serving one label apart. On a host where `up` runs, the report also joins each job to the samples taken while it ran, and adds the median lowest memory available on the VM and host and the P90 of VM swap in use.

`runnerbox summary --repo owner/name` prints a week's markdown from the local logs, without calling GitHub: the jobs that used the most runner time, what `up` did (runners, failures, runners removed for memory or a new image, memory waits, image builds), and how close each install's machines came to running out. `--redact` replaces every repo, workflow, job, runner, install and kind name with a hash keyed by `summary.key` in the state directory. A name hashes the same every week, so summaries can be compared, but the hashes can't be checked against guessed names without the key.

To keep history and a summary current on the host, enable the timer in [`deploy/`](deploy): `systemctl --user enable --now runnerbox-report@owner__name.timer`, with `/` written as `__`. Each hour it syncs the last 2 days and writes a redacted 7-day summary to `~/.local/state/runnerbox/owner__name.summary.md`. It reads `GITHUB_TOKEN` from `~/.config/runnerbox/report.env`, which should be owner-only and hold a fine-grained token that can read the repository's Actions.

Each job becomes one line in `~/.local/state/runnerbox/<owner>__<name>.ndjson`, or under `XDG_STATE_HOME` if that's set. Syncs resume where they stopped. Job and branch names can be private, so the log stays outside your checkout.

Syncing makes at least one GitHub request per run, so a busy repository can take a while. It stops with 1,000 requests left in the hourly limit, or 20% for tokens with a small limit, because that limit is shared with everything else using the same account. Run it again after the reset to continue.

## VM setup

Jobs run in containers inside one VM, behind a libvirt network filter. The host needs KVM, libvirt (`qemu-system-x86`, `qemu-utils`, `libvirt-daemon-system`, `virtinst`) and `xorriso`, plus `br_netfilter` loaded with `net.bridge.bridge-nf-call-iptables=1`.

`runnerbox setup check` reads whether an Ubuntu host has all of that and more: KVM, sleep turned off, Wi-Fi power saving, the libvirt groups and storage pool, linger, and unattended updates with a nightly restart. It changes nothing, and names what needs fixing and whether that takes sudo. `--json` prints the same for scripts and the app. Things only a person can change, such as graphics memory reserved in the BIOS or a passphrase at boot, show as notes.

The desktop and web app show the same check under Runners, Set up, checked when the page opens and when you ask. It shows one admin command to copy and run in a terminal on the machine: `runnerbox setup fix --needed`, which checks again and runs every fix that needs root under one sudo, naming each as it starts. The app never runs it, and shows the script it would run as root now, to read first. On a Mac it says the check doesn't apply.

`runnerbox setup fix <fix>` runs one of the fixes it names, as root through sudo, then checks again. Each fix is a short fixed script that's safe to run twice; `--print` shows it instead, to read or run yourself with bash. `serve-from-release` needs no sudo: it moves a `runnerbox serve` that runs from a checkout onto the newest signed nightly (or `--release <version>`), points its user unit and `~/.local/bin/runnerbox` at it, and turns off the checkout's update timer, so the app sees its version and can update it. `power-quiet` turns CPU boost off and sets the energy preference to `power`, kept across restarts, which runs a busy machine much cooler and quieter for slightly slower jobs; `power-balanced` puts back the system's defaults. Without a terminal, the first line of stdin is the sudo password (empty when sudo needs none), so a script can run a fix without storing it.

```bash
ssh-keygen -t ed25519 -N '' -f ~/.config/runnerbox/vm_key
node runnerbox.js vm render --config vm.json --out ~/.local/share/runnerbox/vm
~/.local/share/runnerbox/vm/create.sh
```

Copy [`runnerbox.vm.example.json`](runnerbox.vm.example.json) to start. `render` only writes files: a cloud-init seed, the network filter and `create.sh`. Read `create.sh` before you run it. It downloads and checks the cloud image, defines the filter, reserves the VM's address in the libvirt network, boots the VM, and pins its SSH host key in `known_hosts` on first login.

- **Base image:** use Ubuntu 24.04. Its default kernel stays on 6.8 through updates.
- **Firewall:** the VM can reach the internet and the gateway's DNS. It can't reach private, CGNAT, link-local, multicast or broadcast addresses, so not the host's private addresses, your LAN, a tailnet or cloud metadata. IPv6 is dropped, and the VM can only send from its own MAC and reserved address. Only the host can SSH in. CI builds the VM on a clean machine and checks this from inside it. Public addresses of your own machines are still reachable, as the [threat model](docs/threat-model.md) explains.
- **Rebuilding:** `create.sh` checks for a VM, filter, volumes or DHCP reservation left from an earlier run before it changes anything, and stops if it finds one. Remove the VM first (`virsh destroy`, `virsh undefine`, then delete its two volumes), then the filter (`virsh nwfilter-undefine`), then the DHCP reservation (`virsh net-update <network> delete ip-dhcp-host`).

## Runners

`runnerbox up` keeps runners waiting in a VM you've already set up with Docker and your image. Each one gets a registration that works for one job, then a fresh container.

```bash
docker build -t runnerbox-base image   # in the VM
docker build -t runnerbox-base-docker image/docker   # in the VM, for kinds with "docker": true
docker build -t runnerbox-dev image/dev   # in the VM, optional: one image for most repos
node runnerbox.js up --config /path/to/config.json   # on the host, never inside the VM
```

`runnerbox-dev` adds what most projects' jobs use to the base: Node with pnpm, bun and EAS, Python with uv, Rust and cmake, Playwright's system libraries (not its browsers), gh and the AWS CLI. With it, one kind can serve every repository, and only a project with heavier needs builds its own image `FROM` it.

Copy [`runnerbox.example.json`](runnerbox.example.json) to start. To run it as a service, use [`deploy/runnerbox@.service`](deploy/runnerbox@.service).

- `name` prefixes this install's containers and runners, so give each install on a VM its own.
- `scope` is `{ "org": "name" }` or `{ "repo": "owner/name" }`. Prefer the narrowest one that works.
- `allowPublicRepos` is `false` unless you set it, and setting it needs [`jobVms`](#a-vm-for-each-job), so a stranger's job never shares a VM with yours. While it's off, `up` checks GitHub before every registration and starts no runner for a public repository, or for an org whose default runner group allows public repositories. If GitHub doesn't answer, no runner starts either. The check uses the same token: repository metadata for a repo scope, and the runner group's settings for an org.
- `githubApp: true`, instead of `tokenFile`, registers an org's runners through `runnerbox serve`'s GitHub sign-in, so there's no token to paste or rotate. The RunnerBox App needs the org's "Self-hosted runners: Read and write" permission, accepted by an org owner, and the signed-in user must be an org admin. `up` asks `serve` over an owner-only socket and only ever gets one job's registration back.
- `tokenFile` must have `600` permissions. Use a fine-grained token that can only do this: "Self-hosted runners: Read and write" on the organization, or "Administration: Read and write" on one repository. The repository permission can do far more than mint runners, so an org token is safer when you have an org. There's no fallback to your `gh` login.
- `vm.knownHostsFile` must already hold the VM's host key. SSH refuses to connect otherwise.
- `org` on a kind registers its runners for that org instead of the install's scope, so one machine serves several orgs from one pool. It needs `githubApp`, with the App's runner permission accepted in each org. A kind's `slots` caps how much of the pool that org can take. Keep orgs you don't fully trust out of a shared VM: give them an install of their own with `jobVms`.
- `pool` (`{ "slots": 10, "warm": 1 }`) shares that many slots across the kinds by demand, and each kind's own `slots` becomes its most. A kind keeps `warm` runners waiting, plus one for each job GitHub has queued for its label, which `runnerbox serve` reads through its GitHub sign-in or `report.env`, every 20 seconds. On a machine linked to a Connect relay that forwards the App's events, with `--relay-checks-github`, `serve` also subscribes to runner events for each pool's org, and a job queued for one of its labels makes it look within a second or two instead of at the next poll, at most every 10 seconds and only while at least half the token's hourly budget is left; the event only prompts the look ([docs/relay-github.md](docs/relay-github.md)). When the pool is full and a kind has jobs waiting, another kind's idle runner beyond its need gives its slot up. If `serve` can't say what's queued, every kind may fill its own slots. Not yet with `jobVms`. `quietHours` (`{ "from": "09:00", "to": "18:00", "slots": 4 }`) gives the pool fewer slots in a daily window, in the host's local time, such as when you're in the room with it: idle runners beyond that give their places up, and busy ones finish their jobs first.
- `memoryFloor` is the memory, in MiB, that the host and the VM must each have available before a slot registers a runner. While either is below its floor, slots wait, and a runner still waiting for a job is removed. A runner that's already running a job keeps it. Runners that registered while memory was fine can still take jobs that arrive at the same moment, so set the VM's floor to at least one job's `memoryReservation`. `0` turns a check off.
- `runners` lists the kinds of runner this install offers, such as one per toolchain or size. Every kind checks the install's `memoryFloor` unless it sets its own, so together they share the machine, while each kind's `slots` caps how many of its runners wait at once. Slots waiting for memory get it in the order they started waiting, whatever their kind, so a slot whose job just ended can't jump ahead of one that has been waiting. A slot only waits behind slots whose floor is no higher than its own, so a kind with a lower floor still starts while a heavier kind waits. Each has:
  - `name`, up to 20 letters and digits, which names its containers (`<install>-<name>-slot<n>`) and runners. It can't contain `-`, so its names can't match another install's.
  - `label`, the `runs-on:` label its jobs ask for. Labels must differ between kinds.
  - `slots`, how many of its runners wait for jobs at once.
  - `image`, either a prebuilt image's reference, or `{ "name": "app-ci", "context": "/path/on/host" }`. A context is a directory holding your Dockerfile, which starts `FROM runnerbox-base`. `up` builds it in the VM, tagged by a hash of its files, before that kind's slots start. It checks every 5 minutes, and when a file has changed, it builds again, provided memory is above its floor. A runner waiting for a job is restarted on the new tag within about a minute, so the next job gets it, though a job queued in that minute still runs on the old one. A job already running finishes on the image it started with. Old tags are removed as soon as no container uses them. A failed build leaves new containers on the last good image.
  - `image.rebuildDays`, optional, from 1 to 90, rebuilds a context's image from scratch on that schedule, even when no file changed. Docker otherwise reuses cached layers, so whatever a Dockerfile installs without a version stays at its first build's version for good. Every build of that context, scheduled or after a file change, runs every step again with `--no-cache`, and the result is swapped in like any other new tag. It doesn't pull the `FROM` image again, because `--pull` can't find `runnerbox-base`, which only exists in the VM. Pin a registry `FROM` by digest and let Dependabot move it. Pinned versions in the Dockerfile stay pinned, so bump those yourself or with a bot such as Renovate.
  - `limits`, the container's memory, CPU and process limits.
  - `env`, environment variables set in every job's container. Test runners size their worker counts from the VM's CPUs, not the container's share, so cap them here.
  - `allowedWorkflows`, optional, lists the only workflows whose jobs may run on this kind. Each entry is matched against the job's workflow ref, such as `owner/name/.github/workflows/ci.yml@refs/heads/main`, and `*` matches any run of characters. Any other job fails before its first step, and its runner is used up. A pull request's ref ends in `refs/pull/<number>/merge`, whether it comes from a fork or your own branch, so a list of branches and tags keeps every pull request off these runners. Send those jobs to another runner in the workflow's `runs-on`, or they fail here.
  - `memoryFloor`, optional, replaces the install's floor for this kind. A kind for jobs that finish in seconds, such as path filters and secret scans, can have a low floor, small `limits` and several `slots`, so those jobs don't queue behind long ones while memory is short.
  - `docker`, optional. `true` gives each job its own Docker daemon: the container runs under sysbox, and its image must start the daemon, as `runnerbox-base-docker` does. It needs sysbox in the VM. VM setup installs it on first boot, so a VM made before that needs it installed by hand: stop every container first, because installing it restarts Docker, then install the `.deb` named in `src/vm/cloud-init.ts` after checking its sha256. Without sysbox, every slot of that kind fails with `unknown or invalid runtime name: sysbox-runc`.

`up` records a sample of the host, the VM and its containers every minute, plus one line for each runner, memory wait and image build, in local files described in [docs/analytics.md](docs/analytics.md). It also keeps `state.json` beside them, with what each slot is doing now, for the desktop app's Runners view.

Stopping `up` (SIGTERM or Ctrl-C) drains it: no slot registers again, runners still waiting for a job are removed, and `up` exits once every busy job has finished. A second signal exits at once, and busy containers then finish in the VM on their own. If `up` was killed or the machine lost power, the next `up` removes the runners it left listed as offline, 5 minutes after it starts. Don't start `up` again while one is still running, because each slot starts by removing its container, which kills the job in it. The service unit gives a drain 30 minutes. Lowering `slots` can leave containers running in the VM until their job finishes, so remove those with `docker rm -f`. If the VM or SSH is down, slots log that they're waiting for memory and register nothing, unless `memoryFloor.vmMiB` is `0`. If the image is broken, a slot waits a minute between attempts, and each attempt registers a runner that shows as offline until GitHub removes it.

## A VM for each job

By default every job shares one VM, so a job that escapes its container can read its neighbours and wait for later jobs. Add `jobVms` and that VM stops running jobs. It becomes the builder, which only builds images, and each job runs in its own copy of it, destroyed with its disk when the job ends. Start from [`runnerbox.jobvms.example.json`](runnerbox.jobvms.example.json).

- `jobVms.builder` is the VM's libvirt name, `name` in the config `vm render` read. `pool`, `network` and `gateway` are that config's too. A VM you built another way works as a builder if its disk is a volume in `pool`.
- `jobVms.addresses` lists one free address in that network for each slot, counted across all kinds. `up` reserves them and defines one more network filter, `<install>-job`, with the same rules as the VM's. It only adds what's missing, and stops if another machine has an address.
- Every kind needs `vm`, the CPUs and memory each of its jobs' VMs gets. One install can't mix the two ways, because copying the builder shuts it down. The kind's `limits`, `image`, `env` and `docker` work as before, inside the job's VM.
- `memoryFloor.vmMiB`, the install's and any kind's, must be `0`, since no job runs in the builder. Set `hostMiB` to at least one job VM's `memoryMiB`.
- The user running `up` must be able to manage `qemu:///system`, which on most systems means the `libvirt` group. That group can do anything root can on the host.
- The pool needs room for two copies of the builder's disk, plus up to the builder's `diskGiB` for each slot, because a job can fill its own disk.

`up` copies the builder's disk the first time a slot needs it, and again when a slot needs an image the copy doesn't have. A copy shuts the builder down for about as long as the disk takes to copy, then starts it again. Jobs already running aren't touched, and copies no job uses are deleted. An image you built in the builder by hand is only picked up when `up` restarts.

A job VM has to boot before its runner starts listening, and a job that arrives in that time spends it queued. Exiting `up` with a second signal leaves busy job VMs running, and the next `up` destroys each slot's when that slot starts. Samples cover the host and the builder, not job VMs, so `report` shows no machine data for these jobs yet.

A builder made by an earlier release needs one change first, because its copies would otherwise share one identity on the network. In the builder, add `dhcp-identifier: mac` under the interface in `/etc/netplan/50-cloud-init.yaml`, next to `dhcp4: true`, and run `sudo netplan apply`.

## Reproduce containers

An install with a `reproduce` block lets `runnerbox serve`, on the same machine and as the same user, ask `up` for a throwaway container in which to rerun a failing step. It's for a thread in the desktop app; without the block there's no socket and `up` behaves as before.

```json
"reproduce": { "sourceTokenFile": "/home/example/.config/runnerbox/source-token" }
```

- `sourceTokenFile` holds a second fine-grained token that can only read code: "Contents: Read-only" on the repositories you want reproduced. It must be owner-only, and `up` refuses it if it's the token that mints runners, by path or by contents. `up` downloads the commit with it on the host and streams the files into the container, so neither token reaches the VM.
- The container is a job's container without the job: the kind's image (the tag the job ran on, if it's still in the VM), runtime, limits and env, behind the same network filter, with no mounts, no registration and no token. Its files are in `/work`.
- One reproduce runs at a time. It starts only while no slot waits for memory and the VM has the kind's floor plus its memory limit available. It's removed as soon as a slot has to wait for memory, after 5 minutes idle, after 30 minutes, or after 40 commands. Each command gets at most 10 minutes. `up` removes any left over when it starts and when it drains.
- It refuses public repositories, since their commits can come from anyone's pull request and the container shares the VM with your jobs. It doesn't run with `jobVms` yet.
- The network can be kept for the first command only, which installs dependencies, and cut after it.
- `up` answers on `<state>/<install>/control/up.sock`. Its directory must belong to the user running `up` and be closed to everyone else. For one release it also answers reproduce requests at the old `<state>/<install>/reproduce/up.sock`, for a `serve` that's older than it.
- In a thread, Reproduce asks before it starts one, and needs `threads:reproduce`, which pairing by address or SSH grants and Connect never does. The container runs on the image the job's runner recorded. While it runs, that thread's turns get one more tool, `repro_exec`, to run a shell command in it; each command and the end of its output show in the thread. Stop container removes it. When `up` removes it on its own, the thread says why within a minute, or before the next question.

## Approved changes

An install with `"changes": true` lets you approve, in the desktop app, a change to its numbers that the agent in a thread proposed. Without it, nothing changes the file but you.

```json
"changes": true
```

- A change can only set a kind's `slots`, the install's or a kind's `memoryFloor`, and a kind's `limits.memory`, `memoryReservation`, `memorySwap` and `cpus`. A kind's own floor can only be changed if it already has one. Nothing else, including tokens, scope, `allowedWorkflows`, `reproduce`, images, `env`, the VM and the list of kinds, is reachable.
- `up` checks each change itself, whatever the request says.
  - Bounds: slots from 1 to double the current count, at most 64. Floors up to the machine's memory. Memory limits up to the memory of the VM the kind's containers run in, and swap up to twice that. CPUs up to that VM's. That's the VM `up` measures, or with `jobVms`, the kind's own `vm`.
  - A kind's memory limits must keep `memoryReservation` ≤ `memory` ≤ `memorySwap`, which Docker requires.
  - The changed file must pass every check `up` makes when it starts, including the `jobVms` rules, so a change can't leave `up` unable to start.
  - Every field must still hold the value the proposal was based on, so a hand edit since then makes it refuse.
  - One change waits at a time, and approvals that arrive together are taken one after another.
- By default a change waits for a moment when none of this install's runners is running a job, which it asks GitHub with the install's own token, for up to 6 hours. If no such moment comes, the change is dropped and logged as not applied. "Now" applies it at once. Either way `up` drains: busy jobs finish, then it exits, and its service manager starts it again on the new file. A stop signal during that drain still drains; only a second signal exits at once. If anything fails while applying, such as reading the VM's size, the change is logged as not applied and `up` carries on.
- Before writing, `up` keeps the old file beside it as `<config>.<time>.bak`, owner-only, the newest five. It logs every change, applied or not, with who approved it, in `<state>/<install>/changes.ndjson`.
- VM installs only. A host install's schema has no `changes`, and `up` refuses a change to one.
- In a thread, the agent can read an install's numbers and their bounds (`install_settings`), and propose a change with `propose_change`. That only records the proposal. The thread shows every field before and after, with the agent's reason, and you approve or decline it there or in Settings, Changes. Approving asks whether to apply it when no job is running or now. A proposal expires after 24 hours, and each is approved on its own, exactly as shown: the app sends back the proposal's hash, and the server refuses anything else. Settings, Changes lists what was applied, with Revert, which proposes the previous values back for you to approve the same way. A proposal links to the run on GitHub, where a rerun happens.
- With `changes` on, Settings, About can also restart an install's runners once a server update has left them on the old version: "Restart the runners when no job is running" waits, as an idle change does, for up to 6 hours, then restarts them through the same drain. It needs `access:write`, and is logged in `changes.ndjson` with who asked. Approving needs `changes:approve`. Pairing by address or SSH grants it, and a device paired with every scope before it existed gets it. Connect sessions and MCP tokens never do.

## Jobs on a Mac's own OS

A Linux VM can't sign a Mac app. A host install runs jobs on the Mac itself, with no VM or container around them, so it protects much less. Read [what it gives up](docs/threat-model.md#jobs-on-the-hosts-own-os) first, and only give it workflows you'd run on that Mac by hand.

```bash
node runnerbox.js host render --config mac.json --out ~/.local/share/runnerbox/mac
sudo ~/.local/share/runnerbox/mac/setup.sh
node runnerbox.js up --config mac.json
```

Copy [`runnerbox.host.example.json`](runnerbox.host.example.json) to start. It needs a Mac with Apple silicon. `render` only writes files. Read `setup.sh` and `run-job` before you run setup, because both run as root. Setup creates the job user, removes other accounts' access to your home folder, installs `run-job` and the files it reads under `/usr/local/libexec/runnerbox/<name>`, downloads the runner and checks its sha256, and adds one sudoers rule that lets you run `run-job` as root without a password. Run `render` and setup again after you change the config or update runnerbox.

To run it as a service, use [`deploy/io.runnerbox.plist`](deploy/io.runnerbox.plist). It runs while you're logged in, and stopping it drains like any other `up`.

A host config has `host` in place of `vm`, and its one runner has no `image`, `limits` or `docker`:

- `host.user` is an account that exists only to run jobs. It's a standard user, hidden from the login window, with a password nobody knows.
- `memoryFloor.hostMiB` works as above. On a Mac it counts free, inactive and speculative memory.
- `runners` holds one kind with one slot, because cleanup removes everything the job user has.
- `allowedWorkflows`, optional, lists the only workflows whose jobs may run here. Each entry is matched against the job's workflow ref, such as `owner/name/.github/workflows/release.yml@refs/tags/v1.2.3`, and `*` matches any run of characters. Any other job fails before its first step. For a job in a reusable workflow, the ref is the workflow that called it. Without the list, every job that asks for the label runs on your Mac.

For each job, `run-job` loads a packet filter that binds only the job user, kills that user's processes, deletes its files, unpacks a fresh runner into an empty home, and runs the job with a clean environment. It cleans up the same way when the job ends. The filter drops the job's TCP and UDP to private, CGNAT and link-local addresses, and all its IPv6 outside loopback. On loopback it drops the job's traffic to every port another account is listening on, and looks for new ones every 5 seconds, so a job can reach its own local services but not yours.

Jobs use the tools already on the Mac, read-only: Xcode's command line tools and whatever is in `/opt/homebrew/bin` and `/usr/local/bin`. They can't install with Homebrew or use `sudo`. Each job starts with an empty home, so it downloads its dependencies again, and the first run of a tool there can take several seconds longer. There are no samples for a host install, so reports show its jobs without machine columns.

## Desktop app

A desktop app shows the same history, plus what CI needs from you, for one or more machines. Each machine runs `runnerbox serve`, which reads the logs above and answers over HTTP and WebSocket. While the app shows the jobs waiting for this machine's runners, `serve` also asks GitHub about them every 20 seconds, with the read-only token in `~/.config/runnerbox/report.env` if that file is owner-only, or else through its GitHub sign-in, below. Without either, that part of the app stays hidden.

The app's Pull requests page lists the open pull requests on the repositories you pick, each with its checks and its review. `serve` reads them as you, through a GitHub App you install on the repositories to review: Settings, then GitHub, shows a code to approve on GitHub, and GitHub hands `serve` a token for your account. No key or secret is involved. The token is kept owner-only on the server's machine and never sent back. It can do what the App was given on those repositories and no more. The App is Runnerbox for GitHub. A fork with its own App names it by `RUNNERBOX_GITHUB_APP_CLIENT_ID` and `RUNNERBOX_GITHUB_APP_SLUG` in the environment `serve` starts with. A pull request opened on a repository you turned on is reviewed on its own, and again on every push; Review does the same for any other. `serve` fetches its head commit as git objects, with nothing checked out, and runs a Claude turn on your account that can read that commit and nothing else on the machine. The score and findings are kept on the server and shown in the app. Posting them on GitHub is off until you turn it on for a repository under Code Review, Repositories. Then each review rewrites one summary comment on the pull request, leaves each finding as a comment on the lines it points at, and sets a `RunnerBox review / <base branch>` status on the reviewed commit, failing while the review has a P1. A branch rule must require the one for its own branch's name, such as `RunnerBox review / main`, or `RunnerBox review / master` where that is the default branch. A rule for a pattern such as `release/*` can't require one context for every branch it matches, and after a branch is renamed its rule must be changed to the new name's context. All of it goes through your sign-in, so it shows under your name, unless the machine is linked to a Connect relay that hands out bot passes and you let it check GitHub access (`runnerbox link --relay-checks-github`). Then it's posted as the App, with a pass for that one repository, and still read through your sign-in. A status never waits for the relay, so one set before a pass comes is under your name. When the relay gives no pass, or GitHub refuses the one it gave, the status and a first summary go out under your name and the review says why; a summary the App already posted is never replaced by one under your name while the relay or GitHub fails, so that review's comment waits until a pass comes. Turning the relay's GitHub access off, or unlinking, is your choice, not a failure: reviews post under your name again, and the App's summary is replaced by yours once. Each change of that setting moves a pull request's summary once at most. Whether a branch rule that requires the status from the App accepts one set under your name hasn't been checked, so don't rely on either. The line comments and the status can each be turned off. GitHub refuses the status unless the App has Commit statuses: Read and write, which Runnerbox for GitHub has and a fork's own App must grant too. [docs/threat-model.md](docs/threat-model.md) has the rows.

```bash
node runnerbox.js serve    # on the machine with the logs: prints a pairing code in a terminal
node runnerbox.js pair     # a fresh code, valid once for 15 minutes
```

`serve` listens on 127.0.0.1:4517. The app opens on one field: type that code and it pairs with the server on the same machine, which it lists once that server answers there. For a server elsewhere, type its address and then its code, or, in the desktop app, its SSH host: the app forwards that machine's port 4517 over SSH and runs the server's `pair --json` there to get a code. It uses your `~/.ssh/config`, keys and agent, and never asks for a password or accepts an unknown host key. The desktop app also lists the `Host` names in your `~/.ssh/config`, and the runnerbox machines that announce themselves on your local network as `<name>.local`, to pick from, without contacting any of them. macOS asks once for Local Network access, which the app needs both to find those machines and to reach them over SSH. A new computer usually isn't let in yet: SSH refuses a host it doesn't know and a key it hasn't been given, and the app then says so and gives the one command that fixes both, `ssh-copy-id <host>`, to run once in a terminal, only for a machine you know, since it gets the password you type there. A host key that changed or was revoked gets a warning and no fix. The SSH port, the server's port there, its command and a code of your own are offered if the first try fails, and in Settings, Connections. While it runs, `serve` announces its machine on the local network over mDNS, as `_runnerbox._tcp`: the machine's name, that it is runnerbox, and SSH's port 22, nothing more. Any network with a private address counts as local, a cafe's or an office's as much as your own, so turn it off on one you don't trust. It sends only on network ports backed by a device that hold private addresses alone, never a VM or container bridge, a bond, VLAN or bridged port, a VPN or a tailnet, under the name the machine's own mDNS responder says it answers for, `scutil --get LocalHostName` on macOS and Avahi's own answer on Linux, which the app connects to as `<name>.local`; on Linux it needs Avahi, so install `avahi-daemon` to be found (systemd-resolved's mDNS isn't asked). Its own port stays on loopback, so connecting still goes over SSH. `serve --no-announce` turns it off for one run, and Settings, Access turns it off for good. To keep it running, enable the user unit in [`deploy/`](deploy): `systemctl --user enable --now runnerbox-serve`. From a checkout, `pnpm runnerbox serve` runs it, and `pnpm --filter @runnerbox/web build && pnpm --filter @runnerbox/desktop build && pnpm --filter @runnerbox/desktop start` runs the app (after `pnpm --filter @runnerbox/desktop ensure:electron` once).

Nightly and stable [releases](https://github.com/aeonentertainment/runnerbox/releases) carry the app: a dmg for Apple silicon (`arm64`) or Intel (`x64`), and an x64 AppImage. [docs/release.md](docs/release.md) explains the two channels. To build it from a checkout instead: `pnpm install`, `pnpm --filter @runnerbox/desktop ensure:electron` once, then `pnpm desktop:dist`. On a Mac that writes unsigned dmgs and zips for both architectures to `apps/desktop/release`, such as `runnerbox-0.0.0-arm64.dmg`. On Linux it writes `runnerbox-0.0.0-x86_64.AppImage`. `pnpm desktop:dist --linux` builds the AppImage from a Mac too. A build from a checkout has no update feed, so it never updates itself. The app carries the web client inside it, so it runs without the checkout.

An app from a release updates itself. It checks its channel shortly after it opens and every four hours, downloads a newer build in the background, and offers Restart to update in the sidebar and in Settings, About, where you pick Stable or Nightly. The sidebar's Update row updates every connected machine at once: each server moves to the release the app is installing, or to the app's own, then the app restarts after a 10 second countdown, which Later puts off. Its confirmation lists each machine it skips and why, such as offline, reached only over Connect, needs a manual update, or the release isn't there or signed for that server. A server that fails holds the app's restart and offers Retry. It never installs an older build, so switching a nightly to Stable waits for the next stable. Only what the release's manifest names, with a matching sha512, is installed, and on macOS only a build signed like the running one. A build from a checkout, an unsigned macOS build and a Linux build that isn't the AppImage never check. When the app reaches a server older than itself, the notice above the page offers Update, and shows each step until the server is back on the app's own release or says why the old one is running again. Settings, About shows how the last update went and which runners still run the old version, with the command that restarts each. A server too old to update itself gets the command that updates `runnerbox.js` on that machine instead, once. It keeps the old file as `runnerbox.js.previous`, and the notice gives the command that puts it back. Over Connect, Update is shown but disabled, since a Connect session can't update a server. The server updates itself like this: `serve` runs the server under a small supervisor, which downloads the exact release beside `runnerbox.js`, checks its sha256 and that it runs on this machine, restarts the server on it, and only puts it in place once it's listening. If it doesn't start, the old version runs again and the server says why. The file it replaced stays as `runnerbox.js.previous`. It's refused while a thread's agent is answering, a monitor is looking into an item, or a reproduce is running. Only `serve` restarts: each install's `up` picks up the new file at its next restart. Once the repository commits a signing key, it installs only releases signed with it, as [docs/release.md](docs/release.md#signing-runnerboxjs) explains. A release made by pushing a tag is never signed, so the app gives the command for it instead. A build from a checkout, or a private repository, can't update this way.

- **macOS:** open the dmg and drag runnerbox to Applications. A release's app is signed and notarized once the release workflow has its signing secrets; until then, and for one you built, it isn't. One you built yourself opens normally. If you copied or downloaded it from elsewhere, macOS refuses the first open: try once, then go to System Settings, Privacy & Security, and choose Open Anyway beside runnerbox.
- **Linux:** the AppImage hasn't been tried on Linux yet. `chmod +x` the AppImage and run it; AppImages need FUSE, which on Ubuntu is the `libfuse2` package. On Ubuntu 24.04 and later, AppArmor stops it from making the user namespaces Electron's sandbox needs, and an AppImage can't carry the setuid helper Electron falls back to, so it's expected to exit with an error about the SUID sandbox helper. Electron's documented fix keeps the sandbox: run the AppImage with `--appimage-extract`, then `sudo chown root:root squashfs-root/chrome-sandbox && sudo chmod 4755 squashfs-root/chrome-sandbox`, and start `squashfs-root/runnerbox`. Don't start it with `--no-sandbox`: that turns off the renderer sandbox the [threat model](docs/threat-model.md) relies on.

Everything above works without a Runnerbox Connect account: the app pairs with each server by address or over SSH. **Runnerbox Connect** is optional, and adds five things: reaching a machine through a managed Cloudflare tunnel after one sign-in, with nothing to open on its network; organizations; Slack alerts; GitHub events, so a pool hears of a queued job in a second or two; and bot passes, so reviews post as the GitHub App rather than under your name. It needs a relay you deploy yourself: [docs/connect-setup.md](docs/connect-setup.md) has the steps and costs, and [infra/relay/README.md](infra/relay/README.md) has the relay itself. To sell plans that raise how many machines an owner links, see [docs/relay-billing.md](docs/relay-billing.md). A machine is linked to you or to an organization you're an admin of. A session made through Connect reads. An admin of that organization, or you on your own link, can also change review settings and memory, only for repositories in the GitHub accounts the machine's owner approved, and not at all on a machine linked with `--members-only`. Nothing else changes through Connect.

To reach your machines from a browser, host the web app from a release yourself: [docs/web-setup.md](docs/web-setup.md). It pairs with a server at an HTTPS address with no Runnerbox Connect account, and with a relay can also sign in to Connect with Clerk in the page.

Each inbox item and each run can have a thread: ask a question beside the evidence, and an agent answers, confirming or correcting the rule's verdict. It runs the `claude` CLI on the server's machine, through the Claude Code login already there, using your Claude subscription. runnerbox ships no Anthropic code and holds no model key unless you add an API account, below. It starts `claude` without the server's other environment variables, so an `ANTHROPIC_API_KEY` there isn't used. Install Claude Code on that machine, and for the subscription account run `claude` once to sign in. Settings, Providers, adds more accounts to run threads as, each with its own model and, for API billing, its own key, which the server keeps owner-only and never sends back. Codex is listed there too, and a Codex account runs either on a Codex home of Runnerbox's own, which `runnerbox codex-login` signs in, or on your own Codex login (Use my Codex login, `~/.codex` by default). Runnerbox uses your login only by pointing Codex at your home, with your MCP servers and hooks turned off; your global `AGENTS.md` may load but grants nothing. It never reads or copies your credential files, sends turns only to OpenAI's built-in provider, and won't use a home another user owns or can write to. Codex accounts take no API key, and Codex turns run held to Runnerbox's tools by Runnerbox's own adapter and Codex's read-only sandbox, on Codex 0.167 only. The menu in the composer's row picks the account for each thread, and Haiku, Sonnet or Opus for it. A turn runs on the composer's pick, then the account's model, then `RUNNERBOX_CLAUDE_MODEL` on the server, then the login's default. A question can carry up to 5 files: PNG, JPEG, GIF or WebP images up to 10 MB, or text files up to 200 KB. They're kept owner-only under `.server/attachments`, 500 MB at most in all, and go with the thread when it's deleted. Attach them with the paperclip, by dropping them on the thread, or by pasting. Delete thread, beside New thread, removes a thread and its files after asking. A question can also refer to up to 3 other threads or runs on the same server, by typing `@` and a word and picking from the list: the agent gets a thread's findings or a run's facts as data, and can't continue the other thread or act on it. While the agent works, one more question can wait in the thread and goes when the turn ends: type it and press Enter, or the queue button beside Stop. Stop or Cancel doesn't send it and puts it back in the composer, and so does a server restart, with a line saying so. The agent can only call the read-only tools `/mcp` serves, with a token that lasts one turn, and threads are kept in the state directory. A session needs `threads:operate`, which pairing by address or SSH grants and Connect never does. A device paired with every scope before threads existed gets them without pairing again. A turn sends that item's evidence, including job and branch names, to Anthropic, as the [threat model](docs/threat-model.md) says.

Settings, Monitors, turns on a monitor, off by default. When a new item appears under "Needs you", the agent looks into it on its own, with the same read-only tools as a thread but no proposals or reproduce. It leaves what it found in that item's thread, marked "Monitor". The sidebar shows "Looked into" beside the item until you open it. The server checks every 15 minutes, and turning monitors on doesn't look into what's already there. Each look uses the account you pick (its subscription, or money on an API key), on Haiku unless you name another model. Looks are capped per day, 5 unless you change it (1 to 20); past the cap, new items are skipped until the server's next day, not saved for later. Threads you start yourself are never counted or held back. Settings shows today's looks and their estimated cost. Changing monitors needs `access:write` and `threads:operate`, as changing accounts does.

Settings, Alerts, holds rules about CI and reviews: a job failed, failed several times in a row, ran slow or waited long for a runner, or a review found a P1. The server checks them every minute and shows what fired under Notifications. On a machine linked to Connect, it also sends each alert's title through the relay, which posts it to the Slack channel the account connected, if the relay's owner set Slack up. Slack alerts are tested locally against a stand-in Slack and not yet deployed, as the [threat model](docs/threat-model.md#runnerbox-connect) says.

An agent you already run can read the same history and runner state over MCP. `runnerbox mcp-token` prints a token and the `claude mcp add` line that uses it. The token only reads, works only at `/mcp`, and can be revoked from the app.

The app is laid out like T3 Code: a sidebar lists what needs you, what's worth watching, and the views to browse (all runs, speed and cost, runners, settings), and whatever you pick opens in one reading column, with the agent's thread and a composer under it. `⌘K` jumps to any page, item or run. With nothing picked, it opens with one sentence on whether anything needs you, and four facts: jobs run, how many passed, how long a typical job waited for a runner, and time on your machines against GitHub's. Below it is what needs you, decided by rules over the logs and written in plain words: what happened, why, and what you can do. That covers failures the machine caused (low memory, a container that died, a lost connection), jobs that keep passing only on retry, jobs that waited over 5 minutes and never got a runner, runner slots that keep failing, and jobs that have become slower. The same problem across repositories, labels or slots is one item. The rest is counted, not listed: one-off failures, failures in a job's own code (the check already told its author), single slow runs, and problems a later run fixed.

## How a project uses it

A workflow only names a label:

```yaml
runs-on: ${{ vars.LINUX_RUNNER || 'ubuntu-24.04' }}
```

Your project never imports runnerbox code, so changing that variable moves your CI on or off it. Once the server is signed in to GitHub, the Runners page reads each repository's workflows and shows the patch that makes a job naming a GitHub label read the variable, for you to copy and commit. Once a job reads the variable, the same page sets it to one of the machine's runner kinds or deletes it, which moves new runs with no commit. That needs the App's Variables permission, which each install's owner accepts on GitHub. A Mac job works the same way: `runs-on: ${{ vars.MAC_RUNNER || 'macos-15' }}`. Containers never get the VM's Docker socket. Jobs that use `services:`, `container:`, Docker actions or `docker build` need a runner kind with `"docker": true` and an image built `FROM runnerbox-base-docker`, which gives each job its own Docker daemon under the sysbox runtime that VM setup installs. The base image is minimal, so anything else a job expects from `ubuntu-24.04` goes in your image layer.

| runnerbox owns | Your project owns |
| --- | --- |
| Launcher, VM setup, firewall, service | Workflows and the variable |
| Minimal base image | An image layer on top of the base |
| Job tracking and reports | A config file: org, label, runner count, memory limits, job env |

Use tagged releases only.

## Build order

1. README and threat model.
2. `runnerbox report`: job history from GitHub's API. Done.
3. Launcher, configured instead of hardcoded. Passed its first real test.
4. Scripted VM setup. CI builds it on a clean machine.
5. Machine stats per job. Done, except in job VMs. Flaky tests come from the logs of failed attempts that passed on retry; JUnit results aren't read yet.
6. Tagged release. Nightlies and release candidates so far; no stable release yet.

## Security

Read the [threat model](docs/threat-model.md) before you run this. `up` refuses a public repository unless you set `allowPublicRepos`, which only an install that gives [each job its own VM](#a-vm-for-each-job) can. Read the threat model's conditions for public repositories before you do.

## License

[MIT](LICENSE)
