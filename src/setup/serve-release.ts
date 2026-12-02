import { execFile } from "node:child_process";
import { chmod, copyFile, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { type } from "arktype";
import { downloadRelease, fetchChecksum, fetchSignature, githubReleases, type ReleaseSource } from "../../apps/server/src/update/download.ts";
import { type ReleaseKey, verifyRelease } from "../../apps/server/src/update/supervisor/signature.ts";

// Moves `runnerbox serve` from a checkout onto a signed release that updates itself, so the app
// sees its real version and its Update button works. Needs no root: everything is the user's own.
// The state directory and environment stay as they are, so paired apps stay paired.

const VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;
const Keys = type({ keys: type({ id: "string", publicKey: "string" }).array() });
const Releases = type({ tag_name: "string", prerelease: "boolean", draft: "boolean" }).array();

type Switch = {
  // The checkout `serve` runs from now, which names the repository and the keys releases are signed with.
  checkout: string;
  home: string;
  // The Node that runs the release: the one running this, which already runs `serve`.
  node: string;
  // A release, such as the app's own; the newest nightly when absent.
  version?: string;
  source?: (repository: string) => ReleaseSource;
  newestNightly?: (repository: string) => Promise<string>;
  systemctl?: (args: string[]) => Promise<void>;
  log?: (line: string) => void;
};

export const releaseDir = (home: string) => join(home, ".local", "share", "runnerbox", "release");
const unitPath = (home: string) => join(home, ".config", "systemd", "user", "runnerbox-serve.service");

export async function switchServeToRelease({ checkout, home, node, version, source = githubReleases, newestNightly = githubNewestNightly, systemctl = userSystemctl, log = () => {} }: Switch) {
  const repository = await originRepository(checkout);
  const keys = await releaseKeys(checkout);
  const wanted = version ?? (await newestNightly(repository));
  if (!VERSION.test(wanted)) throw new Error(`"${wanted}" isn't a runnerbox version.`);
  const from = source(repository);
  const signal = AbortSignal.timeout(5 * 60_000);

  const dir = releaseDir(home);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const staged = join(dir, `.runnerbox.js.${process.pid}`);
  log(`Downloading runnerbox ${wanted} from ${repository}`);
  const sha256 = await downloadRelease(from, wanted, staged, () => {}, signal);
  try {
    if ((await fetchChecksum(from, wanted, signal)) !== sha256) throw new Error("The download doesn't match the release's checksum.");
    const signature = await fetchSignature(from, wanted, signal);
    if (signature === null || !verifyRelease(keys, wanted, sha256, signature)) throw new Error(`Release ${wanted} isn't signed by a key in the checkout's release-keys.json, so it isn't used.`);
  } catch (error) {
    await rm(staged, { force: true });
    throw error;
  }
  await chmod(staged, 0o755);
  await rename(staged, join(dir, "runnerbox.js"));
  log(`Checked its sha256 and signature: ${sha256}`);

  // The checkout's unit is kept beside the new one, to go back to by hand.
  const unit = unitPath(home);
  await copyFile(unit, `${unit}.checkout`).catch(() => {});
  await mkdir(join(home, ".config", "systemd", "user"), { recursive: true });
  await writeFile(unit, serveUnit(node));
  const wrapper = join(home, ".local", "bin", "runnerbox");
  const current = await readFile(wrapper, "utf8").catch(() => null);
  if (current !== null) await writeFile(wrapper, `#!/bin/sh\n# runnerbox from its release, which updates itself.\nexec ${node} ${join(dir, "runnerbox.js")} "$@"\n`, { mode: 0o755 });

  await systemctl(["daemon-reload"]);
  // The nightly git pull has nothing left to update.
  await systemctl(["disable", "--now", "runnerbox-update.timer"]).catch(() => {});
  // Without waiting, since a `serve` that runs this is the one restarting.
  await systemctl(["--no-block", "restart", "runnerbox-serve.service"]);
  log(`runnerbox serve now runs ${wanted} and updates itself from releases.`);
  return { version: wanted, sha256 };
}

// The same unit as deploy/runnerbox-serve.service, pointed at the release and the Node that runs it.
export const serveUnit = (node: string) => `# runnerbox serve for the desktop app, from a signed release that updates itself, written by
# \`runnerbox setup fix serve-from-release\`. Listens on 127.0.0.1:4517 only.
[Unit]
Description=runnerbox server for the desktop app

[Service]
WorkingDirectory=%h/.local/share/runnerbox/release
ExecStart=${node} runnerbox.js serve
Restart=always
RestartSec=10

[Install]
WantedBy=default.target
`;

async function originRepository(checkout: string) {
  const { stdout } = await promisify(execFile)("git", ["-C", checkout, "remote", "get-url", "origin"]);
  const match = /github\.com[/:]([\w.-]+\/[\w.-]+?)(\.git)?\s*$/.exec(stdout);
  if (!match?.[1]) throw new Error(`The checkout's origin isn't a GitHub repository: ${stdout.trim()}`);
  return match[1];
}

async function releaseKeys(checkout: string): Promise<ReadonlyArray<ReleaseKey>> {
  const parsed = Keys(JSON.parse(await readFile(join(checkout, "release-keys.json"), "utf8")));
  if (parsed instanceof type.errors || parsed.keys.length === 0) throw new Error("The checkout's release-keys.json has no keys, so no release can be checked.");
  return parsed.keys;
}

async function githubNewestNightly(repository: string) {
  const response = await fetch(`https://api.github.com/repos/${repository}/releases?per_page=30`, { headers: { accept: "application/vnd.github+json" }, signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`GitHub returned ${response.status} listing ${repository}'s releases.`);
  const releases = Releases(await response.json());
  if (releases instanceof type.errors) throw new Error("GitHub's list of releases didn't parse.");
  const nightly = releases.find((release) => !release.draft && /^v\d+\.\d+\.\d+-nightly\./.test(release.tag_name));
  if (!nightly) throw new Error(`${repository} has no nightly release.`);
  return nightly.tag_name.slice(1);
}

async function userSystemctl(args: string[]) {
  await promisify(execFile)("systemctl", ["--user", ...args], { timeout: 30_000 });
}
