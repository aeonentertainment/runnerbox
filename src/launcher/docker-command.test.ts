import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { jobStartedHook } from "../host/job-started-hook.ts";
import { dockerRunCommand } from "./docker-command.ts";
import { loadLauncherConfig, type VmInstall } from "./launcher-config.ts";

async function example() {
  const config = await loadLauncherConfig("runnerbox.example.json");
  if (!("vm" in config)) throw new Error("the example isn't a VM install");
  return config;
}

const runner = (config: VmInstall) => {
  const [first] = config.runners;
  if (!first) throw new Error("the example has no runners");
  return first;
};

test("the command applies every limit and env var, and only removes this install's container", async () => {
  const config = await example();

  assert.equal(
    dockerRunCommand(config.name, runner(config), 2, "runnerbox-base"),
    "docker rm -f 'example-linux-slot2' >/dev/null 2>&1; { docker network inspect 'example-linux-slot2' >/dev/null 2>&1 || " +
      "docker network create --label 'runnerbox.slots=example' 'example-linux-slot2' >/dev/null; } && " +
      "exec docker run --rm -i --name 'example-linux-slot2' --network 'example-linux-slot2' " +
      "--memory '3600m' --memory-reservation '1500m' --memory-swap '5g' --cpus 4 --pids-limit 4096 " +
      "--shm-size '1g' -e 'EXAMPLE_MAX_WORKERS=2' --pull never 'runnerbox-base'",
  );
});

test("each slot runs on a network of its own, made once and kept for its next job", async () => {
  const config = await example();
  const dir = mkdtempSync(join(tmpdir(), "runnerbox-network-"));
  // A stand-in docker that logs each call and keeps the networks it made in a file. FAIL_CREATE
  // stands for Docker running out of address pools.
  const docker = `docker() { echo "$*" >> log; case "$1 $2" in
    "network inspect") grep -qxF "$3" networks 2>/dev/null ;;
    "network create") [ -z "\${FAIL_CREATE:-}" ] && echo "\${@: -1}" >> networks ;;
  esac; }`;
  const run = (slot: number, env: Record<string, string> = {}) =>
    spawnSync("bash", ["-c", `${docker}; ${dockerRunCommand(config.name, runner(config), slot, "runnerbox-base").replace("exec docker", "docker")}`], { cwd: dir, env: { ...process.env, ...env } });
  for (const slot of [1, 1, 2]) assert.equal(run(slot).status, 0);
  const log = readFileSync(join(dir, "log"), "utf8").split("\n");
  assert.deepEqual(readFileSync(join(dir, "networks"), "utf8").split("\n"), ["example-linux-slot1", "example-linux-slot2", ""]);
  assert.deepEqual(
    log.filter((line) => line.startsWith("run ")).map((line) => line.match(/--network (\S+)/)?.[1]),
    ["example-linux-slot1", "example-linux-slot1", "example-linux-slot2"],
  );

  // Without its network, the slot's container never starts on another.
  rmSync(join(dir, "networks"));
  rmSync(join(dir, "log"));
  assert.notEqual(run(3, { FAIL_CREATE: "1" }).status, 0);
  assert.ok(!readFileSync(join(dir, "log"), "utf8").includes("run "));
  rmSync(dir, { recursive: true });
});

test("env values reach docker literally, whatever they contain", async () => {
  const config = await example();
  const value = `it's $(touch /tmp/owned); "quoted"`;
  const command = dockerRunCommand(config.name, { ...runner(config), env: { VALUE: value } }, 1, "runnerbox-base");

  // A stand-in docker prints its arguments, so this runs the real quoting through a real shell.
  const docker = `docker() { case "$1" in rm | network) return ;; esac; printf '%s\\n' "$@"; }`;
  const output = execFileSync("bash", ["-c", `${docker}; ${command.replace("exec docker", "docker")}`], {
    encoding: "utf8",
  });
  assert.ok(output.split("\n").includes(`VALUE=${value}`));
});

test("an image built in the VM, a context's or runnerbox-base by any tag, is never pulled; a registry's is", async () => {
  const config = await example();
  const built = { ...runner(config), image: { name: "app", context: "/ci-image" } } as const;
  assert.match(dockerRunCommand(config.name, built, 1, "app:abc"), / --pull never 'app:abc'$/);
  for (const image of ["runnerbox-base", "runnerbox-base:0123456789ab"]) {
    assert.match(dockerRunCommand(config.name, { ...runner(config), image }, 1, image), / --pull never /);
  }
  const pulled = { ...runner(config), image: "ghcr.io/example/ci:1" };
  assert.doesNotMatch(dockerRunCommand(config.name, pulled, 1, "ghcr.io/example/ci:1"), /--pull/);
});

test("a docker kind runs under sysbox, never privileged, and other kinds are unchanged", async () => {
  const config = await example();
  const command = dockerRunCommand(config.name, { ...runner(config), docker: true }, 1, "runnerbox-base-docker");
  assert.match(command, / --runtime=sysbox-runc /);
  // Its own copy of the VM's resolver, which its job may change.
  assert.ok(command.includes("cp -f /run/systemd/resolve/resolv.conf '.runnerbox/example-linux-slot1.resolv.conf' && exec docker run"));
  assert.ok(command.includes(` -v "$HOME/.runnerbox/example-linux-slot1.resolv.conf:/etc/resolv.conf" `));
  assert.doesNotMatch(command, /privileged|docker\.sock/);
  assert.doesNotMatch(dockerRunCommand(config.name, runner(config), 1, "runnerbox-base"), /sysbox|resolv/);
});

test("a kind with allowedWorkflows mounts the hook, and the kind's env can't point the runner elsewhere", async () => {
  const config = await example();
  const allowedWorkflows = ["owner/name/.github/workflows/*@refs/heads/main"];
  // The kind's own env can't swap the hook, because the last -e wins.
  const env = { ACTIONS_RUNNER_HOOK_JOB_STARTED: "/tmp/mine.sh" };
  const command = dockerRunCommand(config.name, { ...runner(config), allowedWorkflows, env }, 1, "runnerbox-base");

  // A stand-in docker runs the mounted hook for a listed workflow, then shows the file. A refused
  // job's hook kills the runner's worker, so that path is tested under a stand-in in src/host.
  const home = execFileSync("mktemp", ["-d"], { encoding: "utf8" }).trim();
  const docker = `docker() { case "$1" in rm | network) return ;; esac; for arg; do case "$arg" in "$HOME"/*:ro) hook="\${arg%%:*}";; ACTIONS_RUNNER_HOOK_JOB_STARTED=*) where="$arg";; esac; done
    echo "$where"
    GITHUB_WORKFLOW_REF=owner/name/.github/workflows/ci.yml@refs/heads/main bash "$hook" && echo push-runs
    cat "$hook"; }`;
  const output = execFileSync("bash", ["-c", `cd "$HOME"; ${docker}; ${command.replace("exec docker", "docker")}`], {
    encoding: "utf8",
    env: { ...process.env, HOME: home },
  });
  assert.equal(output, `ACTIONS_RUNNER_HOOK_JOB_STARTED=/runnerbox/job-started.sh\npush-runs\n${jobStartedHook(allowedWorkflows)}`);
  execFileSync("rm", ["-rf", home]);
});
