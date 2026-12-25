import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createServer } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { type HostInstall, loadLauncherConfig } from "../launcher/launcher-config.ts";
import { installPaths } from "./install-paths.ts";
import { jobScript } from "./job-script.ts";
import { jobStartedHook } from "./job-started-hook.ts";
import { jobUserLock } from "./other-installs.ts";
import { pfRules } from "./pf-rules.ts";
import { setupScript } from "./setup-script.ts";

const loaded = await loadLauncherConfig("runnerbox.host.example.json");
if (!("host" in loaded)) throw new Error("the host example isn't a host install");
const config = loaded;

// Stand-ins for the runner's processes, which the hook knows by name: each runs its arguments as a
// child, then says it carried on. Linux names a script's process after its file and macOS after its
// interpreter, and node renames its own main thread on Linux, so each OS gets the one that keeps it.
const dir = mkdtempSync(join(tmpdir(), "runnerbox-hook-"));
const hookPath = join(dir, "job-started.sh");
const allowed = [...(config.runners[0]?.allowedWorkflows ?? []), "owner/name/.github/workflows/publish.yml@refs/tags/*", "owner/name/.github/workflows/*@refs/heads/main"];
writeFileSync(hookPath, jobStartedHook(allowed));
const standIn = (name: string) => {
  const path = join(dir, name);
  if (process.platform === "linux") {
    writeFileSync(path, `#!/bin/bash\n"$@"\necho "${name} continued $?"\n`, { mode: 0o755 });
    return (args: string[]) => [path, ...args];
  }
  copyFileSync(process.execPath, path);
  const code = `const [command, ...args] = process.argv.slice(1);
    const { status } = require("node:child_process").spawnSync(command, args, { stdio: "inherit" });
    console.log("${name} continued", status);`;
  return (args: string[]) => [path, "-e", code, ...args];
};
const worker = standIn("Runner.Worker");
const node = standIn("node");
const step = standIn("step");
const runnerHook = ["bash", "--noprofile", "--norc", "-e", "-o", "pipefail", hookPath];

// Runs the hook as the runner does, under `chain`, outermost first. It runs in a process group of its
// own, so a hook that holds its job is stopped with everything it started.
const hook = (workflowRef: string, chain = [worker]) => {
  const [file = "", ...args] = chain.reduceRight((inner, wrap) => wrap(inner), runnerHook);
  const child = spawn(file, args, { detached: true, stdio: ["ignore", "pipe", "ignore"], env: { PATH: process.env.PATH, GITHUB_WORKFLOW_REF: workflowRef } });
  let stdout = "";
  let stopping: NodeJS.Timeout | undefined;
  // Again until the group is gone, since a kill can land while the hook forks its next sleep.
  const stopGroup = () => {
    try {
      if (child.pid) process.kill(-child.pid, "SIGKILL");
    } catch {
      clearInterval(stopping);
    }
  };
  child.stdout.on("data", (chunk) => {
    stdout += chunk;
    if (stdout.includes("is held") && !stopping) stopping = setInterval(stopGroup, 100);
  });
  return new Promise<{ signal: NodeJS.Signals | null; stdout: string }>((resolve) =>
    child.on("close", (_code, signal) => {
      clearInterval(stopping);
      resolve({ signal, stdout });
    }),
  );
};

test("the hook lets a listed workflow run and stops every other job before any step", async () => {
  const accepted = [
    "owner/name/.github/workflows/release.yml@refs/tags/v1.2.3",
    "owner/name/.github/workflows/release.yml@refs/heads/main",
    "owner/name/.github/workflows/publish.yml@refs/tags/pkg@1.2.3",
    "owner/name/.github/workflows/publish.yml@refs/tags/@scope/pkg@1.2.3",
    "owner/name/.github/workflows/ci.yml@refs/heads/main",
  ];
  const refused = [
    "owner/name/.github/workflows/ci.yml@refs/tags/v1.2.3",
    "owner/name/.github/workflows/release.yml@refs/heads/feature",
    "other/name/.github/workflows/release.yml@refs/tags/v1",
    "owner/name/.github/workflows/ci.yml@refs/heads/x@refs/heads/main",
    "owner/name/.github/workflows/publish.yml@refs/tags/x@refs/heads/main",
    "",
  ];
  const results = await Promise.all([...accepted, ...refused].map((ref) => hook(ref)));
  for (const [index, ref] of accepted.entries()) assert.equal(results[index]?.stdout, "Runner.Worker continued 0\n", ref);
  for (const [index, ref] of refused.entries()) {
    const result = results[accepted.length + index];
    assert.equal(result?.signal, "SIGKILL", ref);
    assert.match(result?.stdout ?? "", /^::error::This runner doesn't accept jobs/);
    assert.doesNotMatch(result?.stdout ?? "", /continued/);
  }
});

test("the hook kills only the worker that started it, and otherwise holds the job", async () => {
  const refused = "owner/name/.github/workflows/ci.yml@refs/tags/v1.2.3";
  const [throughNode, underAStep] = await Promise.all([hook(refused, [worker, node]), hook(refused, [worker, step])]);
  assert.equal(throughNode.signal, "SIGKILL");
  assert.doesNotMatch(throughNode.stdout, /Runner.Worker continued/);
  // A worker further up could be another runner's, such as one whose job ran this. So the hook
  // never returns, and this test stops it.
  assert.match(underAStep.stdout, /couldn't find the runner worker that started this hook, so this job is held/);
  assert.doesNotMatch(underAStep.stdout, /continued/);
});

test("the scripts are valid bash", () => {
  for (const script of [jobScript(config), setupScript(config)]) execFileSync("bash", ["-n"], { input: script });
});

test("the job gets the hook and its env, quoted, and nothing from the caller's environment", () => {
  const [runner] = config.runners;
  const script = jobScript({ ...config, runners: [{ ...runner, name: "macos", label: "x", slots: 1, env: { NOTE: "it's $HOME" } }] });
  assert.match(script, /as_job_user env -i \\\n/);
  assert.ok(script.includes(`'NOTE=it'\\''s $HOME' \\\n`));
  assert.ok(script.includes(`'ACTIONS_RUNNER_HOOK_JOB_STARTED=${installPaths(config).jobStarted}'`));
});

test("every filter rule binds only the job user, and IPv6 loopback stays open to it", () => {
  const rules = pfRules(config).split("\n").filter((line) => line.startsWith("block"));
  assert.equal(rules.length, 2);
  assert.ok(rules.every((rule) => rule.endsWith(" user runnerbox")));
  assert.match(rules[1] ?? "", /on ! lo0 inet6/);
});

// Runs `install`'s rendered run-job as far as its checks go: its folders and lock under `dir`, the
// account and group lookups stood in for, nothing on stdin, and every command that could touch a
// process or the machine replaced by one that fails.
async function runJobChecks(dir: string, install: HostInstall) {
  const bin = join(dir, "bin");
  await mkdir(bin, { recursive: true });
  const stubs = {
    id: `[ "$#" -eq 1 ] && echo 0 || echo 4242`,
    dscl: "echo 'RealName: runnerbox jobs'",
    dseditgroup: "exit 1",
    ...Object.fromEntries(["launchctl", "pkill", "pgrep", "pfctl", "crontab", "sudo", "find", "install", "chflags", "caffeinate", "lsof"].map((name) => [name, "exit 99"])),
  };
  for (const [name, body] of Object.entries(stubs)) await writeFile(join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
  const script = jobScript(install).replaceAll(installPaths(install).installs, join(dir, "installs")).replaceAll("/var/run/", `${dir}/`);
  return spawnSync("bash", ["-c", script], { input: "", env: { PATH: `${bin}:/usr/bin:/bin` }, encoding: "utf8" });
}

async function installed(dir: string, installs: ReadonlyArray<HostInstall>) {
  for (const install of installs) {
    await mkdir(join(dir, "installs", install.name), { recursive: true });
    await writeFile(join(dir, "installs", install.name, "run-job"), jobScript(install));
  }
}

test("run-job refuses a job user that another install's run-job names, and no other", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "installs-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await installed(dir, [config, { ...config, name: "apart", host: { user: "other" } }]);
  assert.match((await runJobChecks(dir, config)).stderr, /actions-runner\.tar\.gz is missing/);

  await installed(dir, [{ ...config, name: "shares" }]);
  const refused = await runJobChecks(dir, config);
  assert.equal(refused.status, 1);
  assert.equal(refused.stderr, `run-job: runnerbox also runs jobs for the install shares. Give each install its own host.user and run setup.sh again.\n`);
});

test("run-job refuses while another job holds its job user, and starts once that job is gone", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "installs-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await installed(dir, [config]);
  const lock = jobUserLock(config).replace("/var/run/", `${dir}/`);
  const holder = spawn("perl", ["-MFcntl=:flock", "-e", 'open(my $f, ">>", $ARGV[0]) or die; flock($f, LOCK_EX) or die; $| = 1; print "held\\n"; sleep 60', lock]);
  t.after(() => holder.kill());
  await new Promise((resolve) => holder.stdout.once("data", resolve));

  assert.match((await runJobChecks(dir, config)).stderr, /another job is running as runnerbox/);
  holder.kill();
  await new Promise((resolve) => holder.once("exit", resolve));
  assert.match((await runJobChecks(dir, config)).stderr, /actions-runner\.tar\.gz is missing/);
});

// Runs run-job's functions in bash with `standIns`, shell functions that replace the commands they
// call. Those run through xargs need a stand-in on `env.PATH` instead.
const runJob = (standIns: string, call: string, env: Record<string, string> = {}) => {
  const script = jobScript(config);
  const functions = script.slice(script.indexOf("other_ports() {"), script.indexOf("IFS= read -r JIT"));
  const vars = "JOB_USER=runnerbox; JOB_UID=600; PF_ANCHOR=com.apple/runnerbox-example; PF_RULES=/dev/null; WORK=$(mktemp -d); SHARED=(/private/tmp /private/var/tmp /Users/Shared /Library/Caches)";
  return spawnSync("bash", ["-c", `set -euo pipefail; ${vars}\n${functions}\n${standIns}\n${call}`], { encoding: "utf8", env: { ...process.env, ...env } });
};

test("the filter blocks other accounts' ports, and isn't loaded at all if lsof fails", () => {
  const lsof = (udp: string) => `lsof() { case "$*" in *TCP*) printf 'p1\\nu501\\nn*:5432\\np2\\nu600\\nn*:3000\\n' ;; *) ${udp} ;; esac; }
    pfctl() { echo "pfctl $*"; cat; }`;
  const nothingFound = runJob(lsof("return 1"), "load_filter");
  assert.equal(nothingFound.status, 0);
  assert.equal(nothingFound.stdout, "pfctl -q -a com.apple/runnerbox-example -f -\nblock return out quick on lo0 proto tcp to port { 5432 } user 600\n");
  const failed = runJob(lsof(`echo "lsof: can't read the kernel" >&2; return 1`), "load_filter");
  assert.notEqual(failed.status, 0);
  assert.doesNotMatch(failed.stdout, /pfctl/);
  assert.match(failed.stderr, /^run-job: couldn't list the ports other accounts listen on\. lsof exited 1: lsof: can't read the kernel\n$/);
});

test("jobs start only when pf's main rules evaluate the anchor before passing anything for good", () => {
  const evaluated = (rules: string) => runJob(`pfctl() { printf '%s\\n' "$RULES"; }`, "anchor_evaluated", { RULES: rules }).status;
  assert.equal(evaluated('scrub-anchor "com.apple/*" all fragment reassemble\nanchor "com.apple/*" all'), 0);
  assert.equal(evaluated('anchor "com.apple/runnerbox-example" all'), 0);
  assert.notEqual(evaluated('scrub-anchor "com.apple/*" all fragment reassemble'), 0);
  assert.notEqual(evaluated('pass out quick all\nanchor "com.apple/*" all'), 0);
  assert.notEqual(evaluated(""), 0);
});

test("every socket others may write to in the shared folders is denied to the job user, and one that stays open is named", async () => {
  const dir = mkdtempSync(join(tmpdir(), "runnerbox-sockets-"));
  // A real socket, so run-job sees that one is still there when its ACL won't go on.
  const stuck = join(dir, "stuck.sock");
  const server = createServer().listen(stuck);
  await once(server, "listening");
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "find"), `#!/bin/bash\necho "$*" > ${dir}/find\nfor s in $SOCKETS; do printf '%s\\0' "$s"; done\necho "$FIND_ERROR" >&2\n`, { mode: 0o755 });
  writeFileSync(join(bin, "chmod"), `#!/bin/bash\necho "$*" >> ${dir}/chmod\nfor a; do [ "$a" != ${stuck} ] && [ "$a" != ${dir}/gone.sock ] || exit 1; done\n`, { mode: 0o755 });
  const close = (sockets: string[], findError = "") => {
    writeFileSync(join(dir, "chmod"), "");
    const result = runJob(`stat() { echo owner; }`, "close_sockets || sockets_open", { PATH: `${bin}:${process.env.PATH}`, SOCKETS: sockets.join(" "), FIND_ERROR: findError });
    return { ...result, chmod: readFileSync(join(dir, "chmod"), "utf8").trim().split("\n").filter(Boolean) };
  };
  const deny = "+a user:runnerbox deny write";

  const closed = close([`${dir}/app.sock`, `${dir}/other.sock`]);
  assert.equal(closed.stdout, "");
  assert.deepEqual(closed.chmod, [`${deny} ${dir}/app.sock ${dir}/other.sock`]);
  // Root searches, root's sockets included, for those whose mode lets others write, past folders
  // the job user can't search and its own.
  assert.equal(
    readFileSync(join(dir, "find"), "utf8"),
    "/private/tmp /private/var/tmp /Users/Shared /Library/Caches -xdev ( -type d ( ! -perm +0011 -o -user runnerbox ) -prune ) -o -type s ! -user runnerbox ( -perm -0002 -o -perm -0020 ) -print0\n",
  );
  // A file gone during the search is no failure. Any other error, such as a folder it couldn't
  // walk through, stops the job.
  assert.equal(close([`${dir}/app.sock`], "find: /private/tmp/x: No such file or directory").stdout, "");
  // A folder macOS closes even to root, as in /Library/Caches, is closed to the job too.
  assert.equal(close([`${dir}/app.sock`], "find: /Library/Caches/com.apple.x: Operation not permitted").stdout, "");
  assert.match(close([`${dir}/app.sock`], "find: /Library/Caches/x: Permission denied").stdout, /^couldn't finish looking for sockets runnerbox could connect to: find: \/Library\/Caches\/x: Permission denied\n$/);
  const cut = close([`${dir}/app.sock`], "find: fts_read: File name too long");
  assert.equal(cut.stdout, "couldn't finish looking for sockets runnerbox could connect to: find: fts_read: File name too long\n");
  assert.deepEqual(cut.chmod, []);

  // One gone before its ACL went on needs none. One still there is named, after trying the rest.
  const open = close([`${dir}/gone.sock`, stuck, `${dir}/app.sock`]);
  assert.equal(open.stdout, `quit the app that made ${stuck}, owner's: runnerbox could connect to it, and it couldn't be closed.\n`);
  assert.deepEqual(open.chmod.slice(1), [`${deny} ${dir}/gone.sock`, `${deny} ${stuck}`, `${deny} ${dir}/app.sock`]);
  server.close();
});
