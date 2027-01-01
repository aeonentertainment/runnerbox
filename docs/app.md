# The app and its server

The app shows what CI needs from you, every run and why it failed, speed and cost, your runners, and your pull requests with their reviews. Each machine runs `runnerbox serve`, which reads that machine's logs and answers over HTTP and WebSocket. One app can show several machines.

![Home in the runnerbox app, on a check that fails in its own code: it's blocking your pull request #42, its last 26 runs as bars with the failures in red, why the code is at fault, the expected and received values, and the failing lines of the test log](images/home.png)

## Install

[Releases](https://github.com/aeonentertainment/runnerbox/releases) carry a dmg for Apple silicon (`arm64`) or Intel (`x64`), and an x64 AppImage.

- **macOS:** open the dmg and drag runnerbox to Applications.
- **Linux:** the AppImage hasn't been tried on Linux yet, and on Ubuntu 24.04 and later it's expected to stop with an error about the SUID sandbox helper. [The fix](#the-appimage-on-ubuntu) keeps the sandbox.
- **Browser, on the same machine:** `node runnerbox.js open` inside a clone, or `open owner/name`, opens the app in your browser, paired, and reads the repository's last 7 days from GitHub while you watch. It uses the running `serve`, or starts one until Ctrl-C. Underneath, `runnerbox.js` carries the app, and `serve` answers it at http://127.0.0.1:4517. Pair it with a code from `runnerbox pair`, or open the link `runnerbox pair --address http://127.0.0.1:4517 --app http://127.0.0.1:4517` prints, which pairs by itself.
- **Browser, elsewhere:** host the web app from a release yourself: [web-setup.md](web-setup.md).

## Connect it to a machine

```bash
node runnerbox.js serve    # on the machine with the logs: prints a pairing code in a terminal
node runnerbox.js pair     # a fresh code, valid once for 15 minutes
```

`serve` listens on 127.0.0.1:4517. The app opens on one field:

- **Same machine:** type the code.
- **Another machine over SSH:** type its SSH host. The app forwards port 4517 and runs the server's `pair --json` there to get a code. It uses your `~/.ssh/config`, keys and agent, and never asks for a password. An unknown host key is refused unless your own SSH settings accept new ones.
- **An address:** type it, then the code.

The app also lists the `Host` names in your `~/.ssh/config` and the runnerbox machines on your local network, without contacting any of them.

**If SSH refuses.** A new computer usually isn't let in yet. The app then gives the one command that fixes it, `ssh-copy-id <host>`, to run once in a terminal, only for a machine you know, since it gets the password you type there. A host key that changed or was revoked gets a warning and no fix. The SSH port, the server's port, its command and a code of your own are offered if the first try fails, and in Settings, Environments.

**A machine that changed its name.** A machine on the network by cable and Wi-Fi can restart as `example-2.local`. When a saved machine's `.local` name stops resolving, the app tries the names announced on the network, and connects to the one that proves the host key your `known_hosts` already trusts for the old name. The machine stays saved under its old name. Typing or picking `example-2.local` connects the same way when its own key isn't known but `example.local`'s is, and saves it as `example.local`. Nothing is copied into `known_hosts`. A name that isn't found shows the machines the app can see instead.

**Local Network on macOS.** macOS asks once for access, which the app needs both to find machines and to reach them over SSH. If it was refused, the app opens that setting and connects once runnerbox is turned on there.

## Being found on the network

While it runs, `serve` announces its machine over mDNS as `_runnerbox._tcp`: the machine's name, that it is runnerbox, and SSH's port 22, nothing more. Its own port stays on loopback, so connecting still goes over SSH.

- Any network with a private address counts as local, a cafe's as much as your own. `serve --no-announce` turns it off for one run, and Settings, Access turns it off for good.
- It sends only on network ports backed by a device that hold private addresses alone, never a VM or container bridge, a bond, VLAN or bridged port, a VPN or a tailnet.
- It uses the name the machine's own mDNS responder answers for: `scutil --get LocalHostName` on macOS, Avahi's on Linux. On Linux, install `avahi-daemon` to be found; systemd-resolved's mDNS isn't asked.
- When that name is the host name with a number the responder added, as `example-2` after something on the network already had `example`, Settings, Access says so, and on Linux gives `sudo systemctl restart avahi-daemon` to get the name back. runnerbox never runs it. The note goes once the name is back.

## Keep the server running

On Linux, put `runnerbox.js` in `~/runnerbox/`, copy [`runnerbox-serve.service`](../deploy/runnerbox-serve.service) to `~/.config/systemd/user/`, then:

```bash
systemctl --user daemon-reload && systemctl --user enable --now runnerbox-serve
loginctl enable-linger   # once, so it starts at boot and outlives your login
```

`node` must be on the PATH of your user services, which a version manager's shell setup doesn't reach.

While the app shows the jobs waiting for this machine's runners, `serve` asks GitHub about them every 20 seconds, with the read-only token in `~/.config/runnerbox/report.env` if that file is owner-only, or else through its [GitHub sign-in](reviews.md#the-github-sign-in). Without either, that part of the app stays hidden.

## What Home shows

Home lists what needs you, with the first item open beside it. It's decided by rules over the logs and written in plain words: what happened, why, and what you can do. That covers failures the machine caused (low memory, a container that died, a lost connection), jobs that keep passing only on retry, jobs that waited over 5 minutes and never got a runner, runner slots that keep failing, and jobs that have become slower. The same problem across repositories, labels or slots is one item.

`⌘K` jumps to a page, an item or a recent run. [Threads, monitors and alerts](agents.md) have their own page.

## Updates

An app from a release updates itself. It checks its channel shortly after it opens and every four hours, downloads a newer build in the background, and offers Restart to update. Settings, About picks Stable or Nightly; [release.md](release.md) explains the two. It never installs an older build. Only what the release's manifest names, with a matching sha512, is installed, and on macOS only a build signed like the running one. A build from a checkout, an unsigned macOS build and a Linux build that isn't the AppImage never check.

**Every machine at once.** Update moves each connected server to the app's release, then restarts the app after a 10 second countdown, which Later puts off. Its confirmation lists each machine it skips and why. A server that fails holds the app's restart and offers Retry.

**How a server updates.** `serve` runs the server under a small supervisor. It downloads the exact release beside `runnerbox.js`, checks its sha256, its signature and that it runs on this machine, restarts the server on it, and only puts it in place once it's listening. If it doesn't start, the old version runs again and the server says why. The file it replaced stays as `runnerbox.js.previous`; if a new one ever won't start, move that back over `runnerbox.js` and restart the service. An update is refused while a thread's agent is answering, a monitor is looking into an item, or a reproduce is running. Only `serve` restarts: each install's `up` picks up the new file at its next restart.

**What can't update this way.** A server too old to update itself gets a command to run on that machine instead, once. So does a release made by pushing a tag, which is never [signed](release.md#signing-runnerboxjs). A build from a checkout or a private repository can't, and neither can a session over Connect.

## Runnerbox Connect (optional)

Everything above works with no account. Connect adds reaching a machine through a managed Cloudflare tunnel after one sign-in, organizations, Slack alerts, GitHub events, so a pool hears of a queued job in a second or two, and bot passes, so reviews post as the GitHub App. It needs a relay you deploy yourself: [connect-setup.md](connect-setup.md) has the steps and costs, and [the relay's README](../infra/relay/README.md) the relay itself. To sell plans on it, see [relay-billing.md](relay-billing.md).

A machine is linked to you or to an organization you're an admin of. A session made through Connect reads. An admin of that organization, or you on your own link, can also change review settings and memory, only for repositories in the GitHub accounts the machine's owner approved, and not at all on a machine linked with `--members-only`. Nothing else changes through Connect.

## Build it from a checkout

```bash
pnpm install
pnpm --filter @runnerbox/desktop ensure:electron   # once
pnpm desktop:dist                                  # writes to apps/desktop/release
```

On a Mac that writes unsigned dmgs and zips for both architectures, and on Linux an AppImage. `pnpm desktop:dist --linux` builds the AppImage from a Mac too. One you built opens normally on that Mac. If you copied it from elsewhere, macOS refuses the first open: try once, then choose Open Anyway in System Settings, Privacy & Security.

To run without packaging, `pnpm runnerbox serve` runs the server, and `pnpm --filter @runnerbox/web build && pnpm --filter @runnerbox/desktop build && pnpm --filter @runnerbox/desktop start` the app.

## The AppImage on Ubuntu

AppImages need FUSE, which is the `libfuse2t64` package on Ubuntu 24.04 and later and `libfuse2` before. On Ubuntu 24.04 and later, AppArmor also stops the AppImage from making the user namespaces Electron's sandbox needs, and an AppImage can't carry the setuid helper Electron falls back to. Electron's documented fix keeps the sandbox:

```bash
chmod +x runnerbox-*.AppImage && ./runnerbox-*.AppImage --appimage-extract
sudo chown root:root squashfs-root/chrome-sandbox && sudo chmod 4755 squashfs-root/chrome-sandbox
squashfs-root/runnerbox
```

Don't start it with `--no-sandbox`: that turns off the renderer sandbox the [threat model](threat-model.md) relies on.
