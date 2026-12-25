import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadLauncherConfig } from "../launcher/launcher-config.ts";
import type { SetupStep } from "../setup/setup-check.ts";
import { loadVmConfig } from "../vm/vm-config.ts";
import { readAnswers } from "./answers.ts";
import { fileExists } from "./file-exists.ts";
import { initPaths } from "./init-paths.ts";
import type { InitContext } from "./init-step.ts";
import { InitStop } from "./init-stop.ts";
import { initSteps } from "./init-steps.ts";
import { runInit } from "./run-init.ts";

const ok = (id: string) => ({ id, title: id, verdict: "ok" as const });
const machineWith = (needsFix: boolean): SetupStep[] => [
  { id: "machine", title: "Machine", checks: [ok("system")] },
  { id: "vm-tools", title: "VM tools", checks: [needsFix ? { id: "packages", title: "KVM and libvirt packages", verdict: "fixable", fix: { id: "vm-tools", sudo: true } } : ok("packages")] },
];

// A 32 GiB, 8-CPU machine in a clone of owner/name that needs the VM tools installed, with
// GitHub saying the repository isn't public. `events` is the order questions and root ran in.
async function standIn(t: { after: (fn: () => Promise<void>) => void }, answers: string[], { visibility = 404 } = {}) {
  const home = await mkdtemp(join(tmpdir(), "init-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const events: string[] = [];
  const state = { fixed: false };
  const next = (question: string) => {
    events.push(`ask ${question}`);
    const answer = answers.shift();
    if (answer === undefined) throw new Error(`Asked more than the test answers: ${question}`);
    return answer;
  };
  const context: InitContext = {
    paths: initPaths(home, {}),
    prompter: {
      say: (line) => void events.push(`say ${line}`),
      ask: async (question, suggested) => next(question) || suggested,
      confirm: async (question, suggested) => {
        const answer = next(question);
        return answer === "" ? suggested : answer === "y";
      },
      secret: async (question) => next(question),
      close: () => {},
    },
    probe: {
      user: "owner",
      run: async (command) => ({ code: 0, stdout: command === "nproc" ? "8\n" : "Avail\n500000000000\n", stderr: "" }),
      read: async (path) => (path === "/proc/meminfo" ? "MemTotal:       33554432 kB\n" : null),
      list: async () => [],
      exists: async () => false,
    },
    checkMachine: async () => machineWith(!state.fixed),
    system: {
      run: async (command, args) => {
        if (command === "git") return { code: 0, stdout: "git@github.com:owner/name.git\n", stderr: "" };
        const key = args.at(-1) ?? "";
        await writeFile(key, "private\n");
        await writeFile(`${key}.pub`, "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIStandIn runnerbox-vm\n");
        return { code: 0, stdout: "", stderr: "" };
      },
      authorizeRoot: async () => void events.push("sudo"),
      runAsRoot: async (script) => {
        events.push(`root ${script.includes("apt-get install") ? "vm-tools" : "?"}`);
        state.fixed = true;
        return 0;
      },
      fetch: async () => new Response(visibility === 200 ? JSON.stringify({ private: false }) : "{}", { status: visibility }),
    },
    self: { node: "/usr/bin/node", file: "/opt/runnerbox.js" },
    answers: async () => {
      const saved = await readAnswers(initPaths(home, {}).answers);
      if (!saved) throw new Error("no answers");
      return saved;
    },
  };
  return { context, events, paths: context.paths };
}

const steps = initSteps({});
// Yes to the fixes, then every suggestion: the clone's repository, the label, the size, the count.
const SUGGESTIONS = ["", "", "", "", ""];

test("every question comes before anything runs as root, and the files it writes are ones up and vm render accept", async (t) => {
  const { context, events, paths } = await standIn(t, [...SUGGESTIONS]);
  await runInit(steps, context, { print: false });

  const lastQuestion = events.findLastIndex((event) => event.startsWith("ask "));
  assert.ok(events.indexOf("root vm-tools") > lastQuestion, "root runs after the last question");
  assert.ok(events.indexOf("sudo") < lastQuestion, "sudo is asked for while questions are still asked");
  assert.ok(events.some((event) => /That's every question\. The rest usually takes 2 to 6 minutes and asks nothing\./.test(event)));

  const config = await loadLauncherConfig(paths.runnerConfig);
  if (!("vm" in config)) throw new Error("init wrote a host install");
  assert.deepEqual(config.scope, { repo: "owner/name" });
  assert.deepEqual(config.runners.map(({ label, slots, image }) => ({ label, slots, image })), [{ label: "linux-box", slots: 2, image: "runnerbox-base" }]);
  assert.equal(config.vm.knownHostsFile, paths.knownHosts);
  assert.equal((await loadVmConfig(paths.vmConfig)).sshPublicKeyFile, `${paths.key}.pub`);
  assert.ok(await fileExists(join(paths.vmDir, "create.sh")));
});

test("run again, it asks nothing and runs nothing as root once that's done", async (t) => {
  const { context, events } = await standIn(t, [...SUGGESTIONS]);
  await runInit(steps, context, { print: false });
  events.length = 0;

  await runInit(steps, context, { print: false });
  assert.deepEqual(events.filter((event) => /^(ask|root|sudo)/.test(event)), []);
});

test("a public repository is refused before anything is written or run as root", async (t) => {
  const { context, events, paths } = await standIn(t, [...SUGGESTIONS], { visibility: 200 });
  await assert.rejects(runInit(steps, context, { print: false }), (error) => error instanceof InitStop && /owner\/name is public/.test(error.message));
  assert.ok(!events.some((event) => event.startsWith("root")));
  assert.equal(await fileExists(paths.config), false, "not even the refused answer is saved");
});

test("a flag that differs from a saved answer wins, and the files follow it after saying what changes", async (t) => {
  const answers = [...SUGGESTIONS];
  const { context, events, paths } = await standIn(t, answers);
  await runInit(steps, context, { print: false });
  events.length = 0;

  answers.push("", "");
  await runInit(initSteps({ label: "gpu-box", slots: "1" }), context, { print: false });
  const config = await loadLauncherConfig(paths.runnerConfig);
  assert.deepEqual(config.runners.map(({ label, slots }) => ({ label, slots })), [{ label: "gpu-box", slots: 1 }]);
  assert.ok(events.includes('say   runners.0.label: "linux-box" → "gpu-box"'));
  // One job at once makes a smaller VM too, so its config is shown and asked about first.
  assert.deepEqual(events.filter((event) => event.startsWith("ask ")).map((event) => event.slice(4)), [`Rewrite ${paths.vmConfig} to match the answers?`, `Rewrite ${paths.runnerConfig} to match the answers?`]);
});

test("a file kept as it is, after a no, stays that way", async (t) => {
  const answers = [...SUGGESTIONS];
  const { context, paths } = await standIn(t, answers);
  await runInit(steps, context, { print: false });
  answers.push("n");
  await runInit(initSteps({ label: "gpu-box" }), context, { print: false });
  const config = await loadLauncherConfig(paths.runnerConfig);
  assert.equal(config.runners[0]?.label, "linux-box");
});

test("GitHub not saying whether it's public stops init too", async (t) => {
  const { context } = await standIn(t, [...SUGGESTIONS], { visibility: 503 });
  await assert.rejects(runInit(steps, context, { print: false }), /didn't say whether owner\/name is public/);
});

test("no to the fixes stops at once, before any question about the jobs", async (t) => {
  const { context, events, paths } = await standIn(t, ["n"]);
  await assert.rejects(runInit(steps, context, { print: false }), InitStop);
  assert.ok(!events.some((event) => event.startsWith("root")));
  assert.equal(await fileExists(paths.config), false);
});

test("--print writes the files and lists the fixes' command without running it", async (t) => {
  const { context, events, paths } = await standIn(t, ["", "", "", ""]);
  const commands = await runInit(steps, context, { print: true });
  assert.ok(!events.some((event) => /^(root|sudo)/.test(event)));
  assert.match(commands.join("\n"), /'\/usr\/bin\/node' '\/opt\/runnerbox\.js' setup fix --needed/);
  assert.ok(await fileExists(paths.runnerConfig));
});

test("a long step that fails names itself and says how to continue", async (t) => {
  const { context } = await standIn(t, [...SUGGESTIONS]);
  context.system.runAsRoot = async () => 100;
  await assert.rejects(runInit(steps, context, { print: false }), /^Error: "Fix this machine as root" failed: The fixes stopped with exit code 100\..*\nRun runnerbox init again to continue from there\.$/s);
});
