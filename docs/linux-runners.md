# Runners on a Linux machine

Each job runs in a fresh container inside a firewalled VM, or in [a VM of its own](#a-vm-for-each-job). You need an x86-64 Ubuntu host with KVM, and room for the VM's disk (60 GiB in the example config). Read the [threat model](threat-model.md) first: `up` refuses public repositories by default, for good reason.

## Start with `runnerbox init`

On the Ubuntu host, as the user the runners will run as (not root), with [`runnerbox.js`](../README.md#install) in your home folder:

```bash
node ~/runnerbox.js init
```

1. It reads the machine as `runnerbox setup check` does. If fixes need root, it prints their whole script and asks.
2. It asks four questions, each with a suggestion: whose jobs (a repository, or an org's name for all of its repositories), the label, how big one job is, and how many run at once. The size and count come from this machine's memory, CPUs and free disk, with the reason in one line.
3. It refuses a public repository. Then it explains the fine-grained token that mints runners, with the one permission it needs, and takes it without showing it. Before keeping it owner-only, it checks that the token can do the job: it lists the runners, then asks GitHub for a registration token, which registers nothing and lapses within an hour, so a read-only token is turned away here. For an org that `runnerbox serve`'s App sign-in already reaches, it offers that instead, with no token.
4. It writes the VM's key and config and renders the VM, then says what `create.sh` does and asks before running it. Last, it asks whether to build `runnerbox-dev` as well.
5. Then, with no more questions, 9 to 53 minutes: it runs the fixes, creates the VM, builds the image in it from this release's tag, and starts `up` as a user service that comes back at boot. It ends once a runner is listening, with the line to put in a workflow, how to stop the runners, and how to remove it all.

Run it again after a failure or Ctrl-C, and it continues where it stopped, changing nothing that's done.

To change an answer later, run it again with the new one, such as `--label gpu-box` or `--size small --slots 1`. It shows what that changes in its files and restarts the runners, draining them first, so busy jobs finish. A new size makes the VM again, which it asks before doing (no is the default; `--yes` makes it again without asking), and it stops the runners first, letting busy jobs finish, for up to 30 minutes. An edit you made to `runnerbox.json` or `vm.json`, such as a second kind, is kept unless you say otherwise: init shows the difference, keeps the file by default and with `--yes`, and keeps a `.bak` whenever it does rewrite one. With `--yes`, an edited `vm.json` and a new size stop init instead, since keeping the file would leave the VM at its old size.

Init only sets up a machine from the start. It won't take over a VM someone made by hand, by the steps below or otherwise: it says so and stops, changing none of it. A file it didn't write is kept unless you say otherwise, and `--undo` removes only what init made. `--print` writes the files and lists every command without running any. `--yes` takes every suggestion, for a script, which then gives the sudo password (without a terminal) and the token on stdin, a line each. `runnerbox init --undo` lists exactly what init made that's still there, and removes it after asking.

Init sets up one install, named `runnerbox`, with its files where the steps below put them: `~/.config/runnerbox/runnerbox.json` and `runnerbox.token`, the VM's key and `vm.json` beside them, and the VM's files in `~/.local/share/runnerbox/vm`. The rest of this guide is the same setup by hand, and the reference for every setting. To use more of it, edit `runnerbox.json` and run `systemctl --user restart runnerbox@runnerbox`, which drains first.

## By hand

1. [Set up the VM](#set-up-the-vm): check the host, fix what's missing, create the VM.
2. [Start the runners](#start-the-runners): build the image, write a config, run `up`.
3. [Use it from a workflow](#use-it-from-a-workflow): point `runs-on:` at your label.

## Set up the VM

Jobs run in containers inside one VM, behind a libvirt network filter. Each slot's container has a Docker network of its own, kept for its next job, so concurrent jobs can't reach each other's ports. The host needs KVM, libvirt (`qemu-system-x86`, `qemu-utils`, `libvirt-daemon-system`, `virtinst`) and `xorriso`, plus `br_netfilter` loaded and bridged traffic passed to iptables, for every bridge with `net.bridge.bridge-nf-call-iptables=1` or for the libvirt network's bridge alone with `/sys/class/net/<bridge>/bridge/nf_call_iptables` set to 1. `up` registers no runner without one of them. Turning it on for every bridge sends all bridged traffic through iptables, so on a host that also runs Docker, which drops forwarded traffic it doesn't know, other bridged VMs can lose their network.

`runnerbox setup check` reads whether an Ubuntu host has all of that and more: KVM, sleep turned off, Wi-Fi power saving, the libvirt groups and storage pool, linger, and unattended updates with a nightly restart. It changes nothing, and names what needs fixing and whether that takes sudo. `--json` prints the same for scripts and the app. Things only a person can change, such as graphics memory reserved in the BIOS or a passphrase at boot, show as notes.

The desktop and web app show the same check under Runners, Set up, checked when the page opens and when you ask. It shows one admin command to copy and run in a terminal on the machine: `runnerbox setup fix --needed`, which checks again and runs every fix that needs root under one sudo, naming each as it starts. The app never runs it, and shows the script it would run as root now, to read first. On a Mac it says the check doesn't apply.

`runnerbox setup fix <fix>` runs one of the fixes it names, as root through sudo, then checks again. Each fix is a short fixed script that's safe to run twice; `--print` shows it instead, to read or run yourself with bash. `serve-from-release` needs no sudo: it moves a `runnerbox serve` that runs from a checkout onto the newest signed nightly (or `--release <version>`), points its user unit and `~/.local/bin/runnerbox` at it, and turns off the checkout's update timer, so the app sees its version and can update it. `power-quiet` turns CPU boost off and sets the energy preference to `power`, kept across restarts, which runs a busy machine much cooler and quieter for slightly slower jobs; `power-balanced` puts back the system's defaults. Without a terminal, the first line of stdin is the sudo password (empty when sudo needs none), so a script can run a fix without storing it.

```bash
mkdir -p ~/.config/runnerbox
ssh-keygen -t ed25519 -N '' -f ~/.config/runnerbox/vm_key
node runnerbox.js vm render --config vm.json --out ~/.local/share/runnerbox/vm
~/.local/share/runnerbox/vm/create.sh
```

Copy [`runnerbox.vm.example.json`](../runnerbox.vm.example.json) to start. `render` only writes files: a cloud-init seed, the network filter, `create.sh` and `update-filter.sh`. Read `create.sh` before you run it. It downloads and checks the cloud image, defines the filter, reserves the VM's address in the libvirt network, boots the VM, and pins its SSH host key on first login, in a `known_hosts` file beside `create.sh`. It ends once the first boot has and sysbox's services are up, and stops saying so if they aren't within a minute. Point `vm.knownHostsFile` in the runner config at that file.

- **Base image:** use Ubuntu 24.04. Its default kernel stays on 6.8 through updates.
- **Firewall:** the VM can reach the internet and the gateway's DNS. It can't reach private, CGNAT, link-local, multicast or broadcast addresses, so not the host's private addresses, your LAN, a tailnet or cloud metadata. IPv6 is dropped, and so is every frame that isn't IPv4 or ARP. The VM can only send from its own MAC and reserved address, and DHCP only to the gateway. Only the host can SSH in, with no agent or X11 forwarded. `up` won't register a runner while bridged traffic skips iptables, both for every bridge and for the VM's own, because the filter then blocks nothing. CI builds the VM on a clean machine and checks this from inside it. Public addresses of your own machines are still reachable, as the [threat model](threat-model.md) explains.
- **More addresses to block:** `blockedRanges`, optional, lists addresses or ranges such as `203.0.113.7` or `203.0.113.0/24` that the filter drops too, such as the host's public addresses or a cloud's metadata address outside link-local.
- **Updating the filter:** a VM keeps the filter it was built with. When `up` says the VM's filter is older than the release's, run `vm render` again with the same config and then `update-filter.sh` from its output. It changes only that filter, keeps its UUID, and the running VM uses the new rules at once. It stops, and names it, if the filter holds a rule runnerbox didn't write. Job VMs' filter is updated by `up` itself.
- **Rebuilding:** `create.sh` checks for a VM, filter, volumes or DHCP reservation left from an earlier run before it changes anything, and stops if it finds one. Remove the VM first (`virsh destroy`, `virsh undefine`, then delete its two volumes), then the filter (`virsh nwfilter-undefine`), then the DHCP reservation (`virsh net-update <network> delete ip-dhcp-host`).

## Start the runners

`runnerbox up` keeps runners waiting in a libvirt VM on the same machine, set up with Docker and your image. Each one gets a registration that works for one job, then a fresh container.

```bash
# On the host, never inside the VM.
node runnerbox.js image --config /path/to/config.json
node runnerbox.js up --config /path/to/config.json
```

`runnerbox image` builds `runnerbox-base` in the VM, or the builder with job VMs, from the release it ships in, then `runnerbox-base-docker` and `runnerbox-dev` when a kind starts from them, by name or in its Dockerfile's `FROM`. Run it again after updating runnerbox: GitHub stops sending jobs to a runner some weeks after a newer one comes out, and the app's Home says when that is for yours. Each image takes its name only once its build succeeds, so a failed build leaves the one there working, and it never removes anything; `docker image prune` in the VM frees the space of old ones. It refuses to build over an image of that name it didn't build, such as one built by hand, until you run it with `--replace`. A kind whose own Dockerfile starts `FROM` one of these images keeps its old image until `up` builds it again: within its `rebuildDays`, or never on its own without one, since its files haven't changed. To have it sooner, change any file in its context, such as a comment in its Dockerfile: `up` hashes the context at every check, so within 5 minutes it builds the new image and switches once it's built, and running jobs keep the old one. With job VMs, restart `up` afterwards, since it copies the builder's disk only as it starts.

`runnerbox-dev` adds what most projects' jobs use to the base: Node with pnpm, bun and EAS, Python with uv, Rust and cmake, Playwright's system libraries (not its browsers), gh and the AWS CLI. With it, one kind can serve every repository, and only a project with heavier needs builds its own image `FROM` it.

Copy [`runnerbox.example.json`](../runnerbox.example.json) to start. To run it as a service, put `runnerbox.js` in `~/runnerbox/`, the config at `~/.config/runnerbox/<name>.json` and [`runnerbox@.service`](../deploy/runnerbox@.service) in `~/.config/systemd/user/`, then run `systemctl --user enable --now runnerbox@<name>` and, once, `loginctl enable-linger`.

- `name` prefixes this install's containers and runners, so give each install on a VM its own.
- `scope` is `{ "org": "name" }` or `{ "repo": "owner/name" }`. Prefer the narrowest one that works.
- `allowPublicRepos` is `false` unless you set it, and setting it needs [`jobVms`](#a-vm-for-each-job), so a stranger's job never shares a VM with yours. While it's off, `up` checks GitHub before every registration and starts no runner for a public repository, or for an org whose default runner group allows public repositories. If GitHub doesn't answer, no runner starts either. The check uses the same token: repository metadata for a repo scope, and the runner group's settings for an org.
- `githubApp: true`, instead of `tokenFile`, registers an org's runners through `runnerbox serve`'s GitHub sign-in, so there's no token to paste or rotate. The RunnerBox App needs the org's "Self-hosted runners: Read and write" permission, accepted by an org owner, and the signed-in user must be an org admin. `up` asks `serve` over an owner-only socket and only ever gets one job's registration back.
- `tokenFile` must have `600` permissions. Use a fine-grained token that can only do this: "Self-hosted runners: Read and write" on the organization, or "Administration: Read and write" on one repository. The repository permission can do far more than mint runners, so an org token is safer when you have an org. There's no fallback to your `gh` login.
- `vm.knownHostsFile` must already hold the VM's host key. The example points at the one `create.sh` writes. SSH refuses to connect otherwise.
- `org` on a kind registers its runners for that org instead of the install's scope, so one machine serves several orgs from one pool. It needs `githubApp`, with the App's runner permission accepted in each org. A kind's `slots` caps how much of the pool that org can take. Keep orgs you don't fully trust out of a shared VM: give them an install of their own with `jobVms`.
- `pool` (`{ "slots": 10, "warm": 1 }`) shares that many slots across the kinds by demand, and each kind's own `slots` becomes its most. A kind keeps `warm` runners waiting, plus one for each job GitHub has queued for its label, which `runnerbox serve` reads through its GitHub sign-in or `report.env`, every 20 seconds. On a machine linked to a Connect relay that forwards the App's events, with `--relay-checks-github`, `serve` also subscribes to runner events for each pool's org, and a job queued for one of its labels makes it look within a second or two instead of at the next poll, at most every 10 seconds and only while at least half the token's hourly budget is left; the event only prompts the look ([docs/relay-github.md](relay-github.md)). When the pool is full and a kind has jobs waiting, another kind's idle runner beyond its own queued jobs gives its slot up, even a warm one, so a queued job doesn't wait behind another kind's warm runner. A free slot goes to a queued job before another kind's warm runner, and a slot still waiting for memory gives its place up the same way. If `serve` can't say what's queued, every kind may fill its own slots. Not yet with `jobVms`. `quietHours` (`{ "from": "09:00", "to": "18:00", "slots": 4 }`) gives the pool fewer slots in a daily window, in the host's local time, such as when you're in the room with it: idle runners beyond that give their places up, and busy ones finish their jobs first.
- `memoryFloor` is the memory, in MiB, that the host and the VM must each have available before a slot registers a runner. While either is below its floor, slots wait, and a runner still waiting for a job is removed. A runner that's already running a job keeps it. Runners that registered while memory was fine can still take jobs that arrive at the same moment, so set the VM's floor to at least one job's `memoryReservation`. `0` turns a check off.
- `runners` lists the kinds of runner this install offers, such as one per toolchain or size. Every kind checks the install's `memoryFloor` unless it sets its own, so together they share the machine, while each kind's `slots` caps how many of its runners wait at once. Slots waiting for memory get it in the order they started waiting, whatever their kind, so a slot whose job just ended can't jump ahead of one that has been waiting. A slot only waits behind slots whose floor is no higher than its own, so a kind with a lower floor still starts while a heavier kind waits. Each has:
  - `name`, up to 20 letters and digits, which names its containers (`<install>-<name>-slot<n>`) and runners. It can't contain `-`, so its names can't match another install's.
  - `label`, the `runs-on:` label its jobs ask for. Labels must differ between kinds.
  - `slots`, how many of its runners wait for jobs at once.
  - `image`, either a prebuilt image's reference, or `{ "name": "app-ci", "context": "/path/on/host" }`. A context is a directory holding your Dockerfile, which starts `FROM runnerbox-base`. `up` builds it in the VM, tagged by a hash of its files, before that kind's slots start. It checks every 5 minutes, and when a file has changed, it builds again, provided memory is above its floor. A runner waiting for a job is restarted on the new tag within about a minute, so the next job gets it, though a job queued in that minute still runs on the old one. A job already running finishes on the image it started with. Old tags are removed as soon as no container uses them. A failed build leaves new containers on the last good image. Each kind records the tag it uses in `images/<kind>.tag` in the install's state directory, so after a restart, while that tag is still in the VM, it stays the last good one, even if the context won't build or is gone.
  - `image.rebuildDays`, optional, from 1 to 90, rebuilds a context's image from scratch on that schedule, even when no file changed. Docker otherwise reuses cached layers, so whatever a Dockerfile installs without a version stays at its first build's version for good. Every build of that context, scheduled or after a file change, runs every step again with `--no-cache`, and the result is swapped in like any other new tag. It doesn't pull the `FROM` image again, because `--pull` can't find `runnerbox-base`, which only exists in the VM. Pin a registry `FROM` by digest and let Dependabot move it. Pinned versions in the Dockerfile stay pinned, so bump those yourself or with a bot such as Renovate.
  - `limits`, the container's memory, CPU and process limits.
  - `env`, environment variables set in every job's container. Test runners size their worker counts from the VM's CPUs, not the container's share, so cap them here.
  - `allowedWorkflows`, optional, lists the only workflows whose jobs may run on this kind. Each entry is matched against the job's workflow ref, such as `owner/name/.github/workflows/ci.yml@refs/heads/main`, and `*` matches any run of characters. Any other job fails before its first step, with none of its steps run, and its runner is used up. On GitHub it shows as failed with no log and no message, because the runner is stopped before it can send either. A pull request's ref ends in `refs/pull/<number>/merge`, whether it comes from a fork or your own branch, so a list of branches and tags keeps every pull request off these runners. Send those jobs to another runner in the workflow's `runs-on`, or they fail here.
  - `memoryFloor`, optional, replaces the install's floor for this kind. A kind for jobs that finish in seconds, such as path filters and secret scans, can have a low floor, small `limits` and several `slots`, so those jobs don't queue behind long ones while memory is short.
  - `docker`, optional. `true` gives each job its own Docker daemon: the container runs under sysbox, and its image must start the daemon, as `runnerbox-base-docker` does. It needs sysbox in the VM. VM setup installs it on first boot, so a VM made before that needs it installed by hand: stop every container first, because installing it restarts Docker, then install the `.deb` named in `src/vm/cloud-init.ts` after checking its sha256. Without sysbox, every slot of that kind fails with `unknown or invalid runtime name: sysbox-runc`.

`up` records a sample of the host, the VM and its containers every minute, plus one line for each runner, memory wait and image build, in local files described in [docs/analytics.md](analytics.md). It also keeps `state.json` beside them, with what each slot is doing now, for the desktop app's Runners view.

Stopping `up` (SIGTERM or Ctrl-C) drains it: no slot registers again, runners still waiting for a job are removed, with a removal GitHub fails tried again for two minutes, never sooner than GitHub asks, and `up` exits once every busy job has finished. A second signal exits at once, and busy containers then finish in the VM on their own. If `up` was killed or the machine lost power, the next `up` removes the runners it left listed as offline, 5 minutes after it starts. Only one `up` runs per install and state directory: a second one with the same state directory, such as one started by hand beside the service, refuses to start while the first holds `<state>/<install>/up.lock`, because each slot starts by removing its container, which kills the job in it. One given another state directory isn't stopped. The service unit gives a drain 30 minutes. Lowering `slots` can leave containers running in the VM until their job finishes, so remove those with `docker rm -f`. If the VM or SSH is down, slots log that they're waiting for memory and register nothing, unless `memoryFloor.vmMiB` is `0`. If the image is broken, a slot waits a minute between attempts, and each attempt registers a runner that shows as offline until GitHub removes it.

## A VM for each job

By default every job shares one VM, so a job that escapes its container can read its neighbours and wait for later jobs. Add `jobVms` and that VM stops running jobs. It becomes the builder, which only builds images, and each job runs in its own copy of it, destroyed with its disk when the job ends. Start from [`runnerbox.jobvms.example.json`](../runnerbox.jobvms.example.json).

- `jobVms.builder` is the VM's libvirt name, `name` in the config `vm render` read. `pool`, `network` and `gateway` are that config's too. A VM you built another way works as a builder if its disk is a volume in `pool`.
- `jobVms.addresses` lists one free address in that network for each slot, counted across all kinds. `up` reserves them and defines one more network filter, `<install>-job`, with the same rules as the VM's, again at every start. It adds only the reservations that are missing, and stops if another machine has an address, or if the filter holds a rule runnerbox didn't write, which it names. Addresses to block go in `jobVms.blockedRanges`, an optional list like the VM config's.
- Every kind needs `vm`, the CPUs and memory each of its jobs' VMs gets. One install can't mix the two ways, because copying the builder shuts it down. The kind's `limits`, `image`, `env` and `docker` work as before, inside the job's VM.
- `memoryFloor.vmMiB`, the install's and any kind's, must be `0`, since no job runs in the builder. Set `hostMiB` to at least one job VM's `memoryMiB`.
- The user running `up` must be able to manage `qemu:///system`, which on most systems means the `libvirt` group. That group can do anything root can on the host.
- Golden copies and job disks go in a directory pool `up` makes for the install, `runnerbox-<install>`, in a directory of that name beside `pool`'s. That pool belongs to runnerbox: every volume in it but its marker, `runnerbox-pool-<install>.marker`, is deleted when `up` starts or no longer needs it, so put nothing else in it. `up` defines the pool with a UUID made from the install's name and makes the directory only if it's missing or empty. It refuses a pool of that name it didn't define, even an empty one, a directory without its marker, one marked for another install, or one that resolves to `jobVms.pool`'s own directory. Nothing outside it is ever deleted. Its filesystem needs room for two copies of the builder's disk, one more for each older copy a long job still runs on when the image changes again, and up to the builder's `diskGiB` for each slot, because a job can fill its own disk. `jobVms.pool` can't be that pool.

`up` copies the builder's disk the first time a slot needs it, and again when a slot needs an image the copy doesn't have. A copy shuts the builder down for about as long as the disk takes to copy, then starts it again. Jobs already running aren't touched, and copies no job uses are deleted. An image you built in the builder by hand is only picked up when `up` restarts.

A job VM has to boot before its runner starts listening, and a job that arrives in that time spends it queued. Exiting `up` with a second signal leaves busy job VMs running. Each job VM carries its install's name in its libvirt metadata, and before the next `up` copies or starts a slot it destroys every one with that mark, deletes everything in the install's pool, and starts the builder if it was left down. A step that fails is logged with libvirt's words and tried again every 30 seconds until it works or `up` is stopped. A domain with a slot's name but without the mark, such as one an earlier version left, is never touched; that slot runs nothing, and its log says how to remove it. An earlier version's job VMs were transient, so `virsh destroy` removes them; `undefine` is only for one `virsh dominfo` calls persistent. That version's slot disks and copies stay in `jobVms.pool`, where `up` no longer deletes anything; list them with `virsh --connect qemu:///system vol-list <jobVms.pool> | grep '<install>-'` and delete the ones you don't need with `vol-delete`. Samples cover the host and the builder, not job VMs, so `report` shows no machine data for these jobs yet.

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

## Use it from a workflow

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
