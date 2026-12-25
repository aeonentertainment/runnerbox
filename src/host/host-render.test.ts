import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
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

const hook = (workflowRef: string) =>
  spawnSync("bash", ["-s"], {
    input: jobStartedHook(config.runners[0]?.allowedWorkflows ?? []),
    env: { GITHUB_WORKFLOW_REF: workflowRef },
    encoding: "utf8",
  });

test("the hook lets a listed workflow run and fails every other job", () => {
  assert.equal(hook("owner/name/.github/workflows/release.yml@refs/tags/v1.2.3").status, 0);
  assert.equal(hook("owner/name/.github/workflows/release.yml@refs/heads/main").status, 0);
  for (const ref of [
    "owner/name/.github/workflows/ci.yml@refs/tags/v1.2.3",
    "owner/name/.github/workflows/release.yml@refs/heads/feature",
    "other/name/.github/workflows/release.yml@refs/tags/v1",
    "",
  ]) {
    const result = hook(ref);
    assert.equal(result.status, 1, ref);
    assert.match(result.stdout, /^::error::This runner doesn't accept jobs/);
  }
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
