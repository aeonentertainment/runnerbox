import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { installCommand, releaseRepository, ROLLBACK_COMMAND, serverIsBehind, restartCommand, serverUpdateCommand, serverVersionWords, staleInstalls, underwayLine } from "./serverUpdate.ts";

test("a server is behind only when it's older than a released app", () => {
  assert.equal(serverIsBehind("0.2.1", "0.2.0"), true);
  assert.equal(serverIsBehind("0.2.1-nightly.20261113.42", "0.2.0"), true);
  assert.equal(serverIsBehind("0.2.1", "0.2.1-nightly.20261113.42"), true);
  assert.equal(serverIsBehind("0.2.1", "0.2.1"), false);
  assert.equal(serverIsBehind("0.2.0", "0.2.1"), false, "a newer server is the app's to catch up with");
  assert.equal(serverIsBehind("0.0.0", "0.0.0"), false, "an app from a checkout can't tell");
});

// Runs the command as the owner would paste it, with `curl` and `systemctl` standing in: curl
// writes what the release would serve, and systemctl records the restart.
async function runUpdate(served: { script: string; sha256Of: string }) {
  const home = await mkdtemp(join(tmpdir(), "rbx-update-"));
  try {
    const bin = join(home, "bin");
    await mkdir(join(home, "runnerbox"), { recursive: true });
    await mkdir(bin);
    await writeFile(join(home, "runnerbox", "runnerbox.js"), "old");
    const sha = createHash("sha256").update(served.sha256Of).digest("hex");
    await writeFile(join(bin, "curl"), `#!/bin/sh\nprintf '%s' '${served.script}' > runnerbox.js\nprintf '%s  runnerbox.js\\n' '${sha}' > runnerbox.js.sha256\necho "$@" > "$HOME/curl-args"\n`);
    await writeFile(join(bin, "systemctl"), `#!/bin/sh\necho "$@" > "$HOME/restarted"\n`);
    await chmod(join(bin, "curl"), 0o755);
    await chmod(join(bin, "systemctl"), 0o755);
    const env = { PATH: `${bin}:${process.env.PATH}`, HOME: home };
    const ran = spawnSync("sh", ["-c", serverUpdateCommand("owner/name", "0.2.1")], { env, encoding: "utf8" });
    const read = (path: string) => readFile(join(home, path), "utf8").catch(() => null);
    const updated = { status: ran.status, installed: await read("runnerbox/runnerbox.js"), previous: await read("runnerbox/runnerbox.js.previous"), restarted: await read("restarted"), curlArgs: await read("curl-args") };
    spawnSync("sh", ["-c", ROLLBACK_COMMAND], { env });
    return { ...updated, rolledBack: await read("runnerbox/runnerbox.js") };
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

test("the command installs this app's release only after its sha256 checks out, keeps the old file, then restarts the server", async () => {
  const good = await runUpdate({ script: "new", sha256Of: "new" });
  assert.deepEqual([good.status, good.installed, good.previous, good.restarted?.trim()], [0, "new", "old", "--user restart runnerbox-serve"]);
  assert.equal(good.rolledBack, "old", "the rollback command puts the kept file back");
  assert.equal(good.curlArgs?.trim(), "-fsSL -O https://github.com/owner/name/releases/download/v0.2.1/runnerbox.js -O https://github.com/owner/name/releases/download/v0.2.1/runnerbox.js.sha256");
});

test("a download that doesn't match its sha256 leaves the old file and doesn't restart", async () => {
  const bad = await runUpdate({ script: "tampered", sha256Of: "new" });
  assert.notEqual(bad.status, 0);
  assert.deepEqual([bad.installed, bad.restarted], ["old", null]);
});

// Runs the install command as pasted in an empty directory, with `curl` standing in: it writes what
// the release would serve, or fails as a download does. Without `sha256sum`, a stand-in exits as a
// shell does for a missing command, as on a Mac too old to ship one.
async function runInstall(served: { script: string } | "fails", sha256sum: "present" | "missing") {
  const dir = await mkdtemp(join(tmpdir(), "rbx-install-"));
  try {
    const bin = join(dir, "bin");
    await mkdir(bin);
    const sha = createHash("sha256").update("new").digest("hex");
    // A good pair left from an earlier download, which a failed one must not pass on.
    await writeFile(join(dir, "runnerbox.js"), "new");
    await writeFile(join(dir, "runnerbox.js.sha256"), `${sha}  runnerbox.js\n`);
    const curl = served === "fails" ? "exit 22" : `printf '%s' '${served.script}' > runnerbox.js\nprintf '%s  runnerbox.js\\n' '${sha}' > runnerbox.js.sha256\necho "$@" > curl-args`;
    await writeFile(join(bin, "curl"), `#!/bin/sh\n${curl}\n`);
    await chmod(join(bin, "curl"), 0o755);
    if (sha256sum === "missing") {
      await writeFile(join(bin, "sha256sum"), "#!/bin/sh\nexit 127\n");
      await chmod(join(bin, "sha256sum"), 0o755);
    }
    const ran = spawnSync("sh", ["-c", installCommand("owner/name", "0.2.1")], { cwd: dir, env: { PATH: `${bin}:${process.env.PATH}` } });
    return { status: ran.status, curlArgs: await readFile(join(dir, "curl-args"), "utf8").catch(() => null) };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("the install command fetches this app's release and fails when runnerbox.js doesn't match its sha256", async () => {
  const good = await runInstall({ script: "new" }, "present");
  assert.equal(good.status, 0);
  assert.equal(good.curlArgs?.trim(), "-fsSL -O https://github.com/owner/name/releases/download/v0.2.1/runnerbox.js -O https://github.com/owner/name/releases/download/v0.2.1/runnerbox.js.sha256");
  assert.notEqual((await runInstall({ script: "tampered" }, "present")).status, 0);
});

test("without sha256sum the install command checks with shasum, and a failed download never reaches the check", async () => {
  assert.equal((await runInstall({ script: "new" }, "missing")).status, 0);
  assert.notEqual((await runInstall({ script: "tampered" }, "missing")).status, 0);
  assert.notEqual((await runInstall("fails", "missing")).status, 0, "a failed download fails, even with a good pair left from before");
  assert.notEqual((await runInstall("fails", "present")).status, 0);
});

test("a server that reports no real version is called older, not 0.0.0", () => {
  assert.equal(serverVersionWords("0.0.0"), "an older version");
  assert.equal(serverVersionWords("unknown"), "an older version");
  assert.equal(serverVersionWords("0.2.0"), "Runnerbox 0.2.0");
});

test("the command names only the repository this build was released from", () => {
  assert.equal(releaseRepository("owner/name"), "owner/name");
  assert.equal(releaseRepository(""), null);
  assert.equal(releaseRepository(undefined), null);
  assert.equal(releaseRepository("owner/name; rm -rf ~"), null);
  assert.throws(() => serverUpdateCommand("owner", "0.2.1"), /owner\/name/);
});

test("the line an update shows says each step in plain words", () => {
  assert.equal(underwayLine({ step: "downloading", version: "0.2.0", received: 4.1 * 1024 * 1024, total: 9.8 * 1024 * 1024 }, "example"), "Updating example to 0.2.0. Downloading, 4.1 of 9.8 MB.");
  assert.equal(underwayLine({ step: "checking", version: "0.2.0" }, "example"), "Updating example to 0.2.0. Checking it.");
  assert.equal(underwayLine({ step: "starting", version: "0.2.0", updateId: "0123456789abcdef" }, "example"), "Updating example to 0.2.0. Starting the new version.");
});

test("the runners still on the old version are those that started before the update finished", () => {
  const install = (name: string, startedAt: string, runsIn?: "container" | "host", stale = false) => ({
    install: name,
    pid: 1,
    startedAt,
    updatedAt: startedAt,
    stopping: false,
    stale,
    kinds: [{ name: "linux", label: "x", image: null, building: null, ...(runsIn ? { runsIn } : {}), slots: [] }],
  });
  const update = { id: "0123456789abcdef", from: "0.1.9", to: "0.2.0", status: "committed" as const, startedAt: "2026-11-14T10:00:00Z", finishedAt: "2026-11-14T10:01:00Z" };
  const installs = [install("ci", "2026-11-14T09:00:00Z", "container"), install("mac", "2026-11-14T09:00:00Z", "host"), install("old", "2026-11-14T09:00:00Z"), install("fresh", "2026-11-14T10:05:00Z"), install("gone", "2026-11-14T09:00:00Z", "container", true)];
  // An install whose state doesn't say where it runs, from an older build, is listed with the command.
  assert.deepEqual(staleInstalls(installs, update), [
    { install: "ci", host: false },
    { install: "mac", host: true },
    { install: "old", host: false },
  ]);
  assert.deepEqual(staleInstalls(installs, { ...update, status: "rolled-back" }), [], "a rollback left the file as it was");
  assert.deepEqual(staleInstalls(installs, null), []);
});

test("a restart command passes the install's name to systemctl as one argument, whatever it holds", () => {
  for (const install of ["ci", "owner/name; rm -rf ~", "it's $(whoami) `id`"]) {
    const command = restartCommand(install).replace(/^systemctl /, "printf '%s\\n' ");
    const printed = spawnSync("sh", ["-c", command], { encoding: "utf8" }).stdout;
    assert.equal(printed, `--user\nrestart\nrunnerbox@${install}\n`);
  }
});
