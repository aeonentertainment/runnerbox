import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadLauncherConfig } from "../launcher/launcher-config.ts";
import { installPaths } from "./install-paths.ts";
import { jobScript } from "./job-script.ts";
import { jobStartedHook } from "./job-started-hook.ts";
import { otherInstallsFunction } from "./other-installs.ts";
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

test("an install sees every other install whose jobs run as its job user, and no others", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "installs-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const installs = [
    { ...config, name: config.name },
    { ...config, name: "shares" },
    { ...config, name: "apart", host: { user: "other" } },
  ];
  for (const install of installs) {
    await mkdir(join(dir, install.name));
    await writeFile(join(dir, install.name, "run-job"), jobScript(install));
  }

  const check = otherInstallsFunction(config).replaceAll(installPaths(config).installs, dir);
  const found = execFileSync("bash", ["-c", `set -euo pipefail\n${check}\nother_installs`], { encoding: "utf8" });
  assert.equal(found, "shares\n");
});
