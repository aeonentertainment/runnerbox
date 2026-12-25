import assert from "node:assert/strict";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { loadLauncherConfig } from "../launcher/launcher-config.ts";
import { loadVmConfig } from "../vm/vm-config.ts";
import { fileExists } from "./file-exists.ts";
import { InitStop } from "./init-stop.ts";
import { initSteps } from "./init-steps.ts";
import { runInit } from "./run-init.ts";
import { standIn } from "./testing/stand-in.ts";
import { undoInit } from "./undo.ts";

const steps = initSteps({});
// Yes to the fixes; every suggestion: the clone's repository, the label, the size, the count; a
// token; yes to create.sh; yes to runnerbox-dev.
const EVERYTHING = ["", "", "", "", "", "good-token", "", ""];
const changes = (events: string[]) => events.filter((event) => /^(root|sudo|stream|systemctl|serve|build)/.test(event));

test("every question, the token and each yes come first; then the machine is fixed, the VM and images built, and the service started, in that order", async (t) => {
  const { context, events, paths } = await standIn(t, [...EVERYTHING]);
  await runInit(steps, context, { print: false });

  const lastQuestion = events.findLastIndex((event) => event.startsWith("ask "));
  const firstChange = events.findIndex((event) => /^(root|stream|systemctl)/.test(event));
  assert.ok(lastQuestion < firstChange, "nothing changes before the last question");
  assert.ok(events.some((event) => event.includes("The rest usually takes 9 to 53 minutes and asks nothing.")));
  assert.deepEqual(
    changes(events).map((event) => event.replace(/^(stream \S+).*(create\.sh|runnerbox-\w+).*$/, "$1 $2").replace(/^(systemctl --user \S+).*$/, "$1")),
    ["sudo", "root vm-tools", "stream env create.sh", "build images runnerbox-base runnerbox-dev", "systemctl --user daemon-reload", "systemctl --user enable", "systemctl --user restart"],
  );

  const config = await loadLauncherConfig(paths.runnerConfig);
  if (!("vm" in config)) throw new Error("init wrote a host install");
  assert.deepEqual(config.scope, { repo: "owner/name" });
  assert.equal(config.tokenFile, paths.token);
  assert.deepEqual(config.runners.map(({ label, slots, image }) => ({ label, slots, image })), [{ label: "linux-box", slots: 2, image: "runnerbox-dev" }]);
  assert.equal(config.vm.knownHostsFile, paths.knownHosts);
  assert.equal((await loadVmConfig(paths.vmConfig)).sshPublicKeyFile, `${paths.key}.pub`);
  assert.equal((await readFile(paths.token, "utf8")).trim(), "good-token");
  assert.equal((await stat(paths.token)).mode & 0o777, 0o600);
  assert.match(await readFile(join(paths.units, "runnerbox@runnerbox.service.d", "init.conf"), "utf8"), /^ExecStart="\/usr\/bin\/node" "\/opt\/runnerbox\/runnerbox\.js" "up" "--config" ".*\/runnerbox\.json"$/m);
});

test("run again, it asks nothing and changes nothing once everything is done", async (t) => {
  const { context, events } = await standIn(t, [...EVERYTHING]);
  await runInit(steps, context, { print: false });
  events.length = 0;

  await runInit(steps, context, { print: false });
  assert.deepEqual(events.filter((event) => event.startsWith("ask ")), []);
  assert.deepEqual(changes(events), []);
});

test("a VM whose first boot failed isn't counted as made: the next run removes it and makes it again, asking only that step's yes", async (t) => {
  const answers = [...EVERYTHING];
  const { context, events, machine } = await standIn(t, answers, { createExit: 1 });
  await assert.rejects(runInit(steps, context, { print: false }), /^Error: "Create the VM" failed: create\.sh exited with 1\. Its last lines:\ncloud-init failed on the first boot\.\nRun runnerbox init again to continue from there\.$/);
  assert.ok(machine.fixed && machine.vm, "the fixes ran, and the VM answers SSH");
  events.length = 0;

  machine.createExit = 0;
  answers.push("");
  await runInit(steps, context, { print: false });
  assert.deepEqual(events.filter((event) => event.startsWith("ask ")).map((event) => event.slice(4)), ["Run create.sh when the questions are done?"]);
  const streams = events.filter((event) => event.startsWith("stream"));
  assert.match(streams[0] ?? "", /^stream bash -c set -euo pipefail.*virsh undefine 'runnerbox'/s, "what the failed run made goes first");
  assert.match(streams[1] ?? "", /^stream env RUNNERBOX_LAUNCH=\w+ bash .*create\.sh$/);
  assert.ok(!events.some((event) => /^(root|sudo)/.test(event)));
  assert.ok(machine.active);
});

test("a public repository is refused before anything is written or run", async (t) => {
  const { context, events, paths } = await standIn(t, [...EVERYTHING], { anonymous: 200 });
  await assert.rejects(runInit(steps, context, { print: false }), (error) => error instanceof InitStop && /owner\/name is public/.test(error.message));
  assert.deepEqual(changes(events), ["sudo"]);
  assert.equal(await fileExists(paths.config), false, "not even the refused answer is saved");
});

test("a flag that differs from a saved answer wins, and the files follow it after saying what changes", async (t) => {
  const answers = [...EVERYTHING];
  const { context, events, paths } = await standIn(t, answers);
  await runInit(steps, context, { print: false });
  events.length = 0;

  answers.push("");
  await runInit(initSteps({ label: "gpu-box" }), context, { print: false });
  const config = await loadLauncherConfig(paths.runnerConfig);
  assert.equal(config.runners[0]?.label, "gpu-box");
  assert.ok(events.includes('say   runners.0.label: "linux-box" → "gpu-box"'));
  assert.deepEqual(events.filter((event) => event.startsWith("ask ")).map((event) => event.slice(4)), [`Rewrite ${paths.runnerConfig} to match the answers? The file as it is now is kept beside it as a .bak.`]);
});

test("a token that can only read is refused at the token step, and GitHub's own errors aren't blamed on the token", async (t) => {
  const { context, events } = await standIn(t, ["", "", "", "", "", "read-only", "good-token", "", ""], { readOnlyTokens: ["read-only"] });
  await runInit(steps, context, { print: false });
  assert.ok(events.some((event) => /GitHub answered 403 to a registration token, which needs Read and write, not Read-only/.test(event)));
  assert.ok(events.includes("github registration-token"));

  const down = await standIn(t, ["", "", "", "", "", "good-token"], { githubDown: 502 });
  await assert.rejects(runInit(steps, down.context, { print: false }), /GitHub answered 502 to listing the runners, which is GitHub's trouble, not the token's/);
});

test("GitHub not saying whether it's public stops init too", async (t) => {
  const { context } = await standIn(t, [...EVERYTHING], { anonymous: 503 });
  await assert.rejects(runInit(steps, context, { print: false }), /didn't say whether owner\/name is public/);
});

test("an org whose runner group takes public repositories is refused by the token's own answer, and the token isn't kept", async (t) => {
  const { context, paths } = await standIn(t, ["", "acme", "", "", "", "good-token"], { groupAllowsPublic: true });
  await assert.rejects(runInit(steps, context, { print: false }), (error) => error instanceof InitStop && /acme's default runner group allows public repositories/.test(error.message));
  assert.equal(await fileExists(paths.token), false);
});

test("a token GitHub refuses is asked for again, and the one that works is kept", async (t) => {
  const { context, events } = await standIn(t, ["", "", "", "", "", "wrong-token", "good-token", "", ""]);
  await runInit(steps, context, { print: false });
  assert.ok(events.includes("say   GitHub doesn't accept that token."));
});

test("an org that serve's App reaches, and can register a runner in, registers through it with no token asked for", async (t) => {
  const { context, events, paths } = await standIn(t, ["", "acme", "", "", "", "", "", ""], { app: true });
  await runInit(steps, context, { print: false });
  const config = await loadLauncherConfig(paths.runnerConfig);
  assert.deepEqual([config.githubApp, config.tokenFile], [true, undefined]);
  assert.ok(!events.some((event) => event.startsWith("ask Paste the token")));
  // It registered a runner through serve and removed it, as up will register them.
  assert.deepEqual(events.filter((event) => event.startsWith("serve")).slice(0, 3), ["serve busy", "serve mint", "serve remove"]);
});

test("a login from before the libvirt group runs create.sh through sg, and one sg can't help stops with what to do", async (t) => {
  const { context, events } = await standIn(t, [...EVERYTHING], { sessionGroups: false });
  await runInit(steps, context, { print: false });
  assert.ok(events.some((event) => /^stream sg libvirt -c .*create\.sh/.test(event)));

  const stuck = await standIn(t, [...EVERYTHING], { sessionGroups: false, sg: false });
  await assert.rejects(runInit(steps, stuck.context, { print: false }), /Log out and in again, or restart, then run init again/);
});

test("no to the fixes stops at once, before any question about the jobs", async (t) => {
  const { context, events, paths } = await standIn(t, ["n"]);
  await assert.rejects(runInit(steps, context, { print: false }), InitStop);
  assert.deepEqual(changes(events), []);
  assert.equal(await fileExists(paths.config), false);
});

test("--print writes the files and lists every long step's commands without running any", async (t) => {
  const { context, events, paths } = await standIn(t, ["", "", "", "", "good-token", ""]);
  const commands = (await runInit(steps, context, { print: true })).join("\n");
  assert.deepEqual(changes(events), []);
  for (const expected of [/'\/usr\/bin\/node' '\/opt\/runnerbox\/runnerbox\.js' setup fix --needed/, /create\.sh/, /'\/opt\/runnerbox\/runnerbox\.js' 'image' '--config' '.*runnerbox\.json'/, /systemctl --user enable --now runnerbox@runnerbox\.service/]) {
    assert.match(commands, expected);
  }
  assert.ok(await fileExists(paths.runnerConfig));
});

test("a runnerbox.js run from Downloads is copied somewhere lasting, and the service runs the copy", async (t) => {
  const { context, paths } = await standIn(t, [...EVERYTHING]);
  const downloaded = join(context.home, "Downloads", "runnerbox.js");
  await mkdir(dirname(downloaded), { recursive: true });
  await writeFile(downloaded, "// runnerbox\n");
  context.self = { ...context.self, file: downloaded };
  await runInit(steps, context, { print: false });
  assert.equal(await readFile(paths.lastingCli, "utf8"), "// runnerbox\n");
  assert.match(await readFile(join(paths.units, "runnerbox@runnerbox.service.d", "init.conf"), "utf8"), new RegExp(`^ExecStart="/usr/bin/node" "${paths.lastingCli}"`, "m"));
});

test("a state.json from before init started the service doesn't count as listening", async (t) => {
  const { context, paths } = await standIn(t, [...EVERYTHING]);
  await runInit(steps, context, { print: false });
  const state = join(context.stateDir, "runnerbox", "state.json");
  const old = JSON.parse(await readFile(state, "utf8"));
  await writeFile(state, JSON.stringify({ ...old, startedAt: "2026-01-01T00:00:00Z" }));
  // Its service still reads as running, so only the state's age says it's stale.
  await assert.rejects(runInit(initSteps({}).filter((step) => step.id === "listening"), context, { print: false }), /No runner was listening after 10 minutes/);
  assert.ok(await fileExists(paths.made));
});

test("a VM made by hand stops init, twice, without anything of it removed, and undo leaves it too", async (t) => {
  const answers = [...EVERYTHING];
  const { context, events } = await standIn(t, answers, { handMade: true });
  for (let run = 0; run < 2; run++) {
    if (run > 0) answers.push("");
    await assert.rejects(runInit(steps, context, { print: false }), (error) => error instanceof InitStop && /init didn't make it, so init changes and removes none of it/.test(error.message) && !/continue from there/.test(error.message));
  }
  assert.ok(!events.some((event) => event.includes("virsh undefine")));
  answers.push("y");
  await undoInit(context);
  assert.ok(!events.some((event) => event.includes("virsh undefine")));
});

test("a new label reaches the running service: the service restarts, draining, onto the new config", async (t) => {
  const answers = [...EVERYTHING];
  const { context, events } = await standIn(t, answers);
  await runInit(steps, context, { print: false });
  events.length = 0;
  answers.push("");
  await runInit(initSteps({ label: "gpu-box" }), context, { print: false });
  assert.ok(events.includes("systemctl --user restart runnerbox@runnerbox.service"));
});

test("a new size rebuilds the VM only on a yes, and stops on a no rather than run at the old size", async (t) => {
  const answers = [...EVERYTHING];
  const { context, events } = await standIn(t, answers);
  await runInit(steps, context, { print: false });

  events.length = 0;
  answers.push("");
  await assert.rejects(runInit(initSteps({ slots: "1" }), context, { print: false }), /The VM keeps its size/);
  assert.ok(!events.some((event) => event.includes("virsh undefine")));

  events.length = 0;
  answers.push("y", "", "");
  await runInit(initSteps({ slots: "1" }), context, { print: false });
  const streams = events.filter((event) => event.startsWith("stream"));
  assert.match(streams[0] ?? "", /virsh undefine 'runnerbox'/);
  assert.match(streams[1] ?? "", /create\.sh$/);
  assert.ok(events.some((event) => event.startsWith("build images")), "its images are built again");
});

test("a file init didn't write is kept on a plain Enter, and a yes keeps a .bak of it first", async (t) => {
  const answers = ["", "", "", "", "", "good-token", "", "", ""];
  const { context, paths } = await standIn(t, answers);
  await mkdir(dirname(paths.runnerConfig), { recursive: true });
  const handMade = `${JSON.stringify({ name: "runnerbox", note: "mine" })}\n`;
  await writeFile(paths.runnerConfig, handMade);
  await runInit(steps, context, { print: false }).catch(() => {});
  assert.equal(await readFile(paths.runnerConfig, "utf8"), handMade, "Enter keeps it");

  answers.push("y");
  await runInit(initSteps({}).filter((step) => step.id === "runner-config"), context, { print: false });
  const backups = (await readdir(dirname(paths.runnerConfig))).filter((name) => name.startsWith("runnerbox.json.") && name.endsWith(".bak"));
  assert.equal(backups.length, 1);
  assert.equal(await readFile(join(dirname(paths.runnerConfig), backups[0] ?? ""), "utf8"), handMade);
});

test("a new size stops the runners first, even ones still draining from a run cut short, and only then removes the VM", async (t) => {
  const answers = [...EVERYTHING];
  const { context, events, machine } = await standIn(t, answers);
  await runInit(steps, context, { print: false });
  // Draining: the unit says "deactivating", so is-active fails while a job still runs.
  machine.active = false;
  events.length = 0;
  answers.push("y", "", "");
  await runInit(initSteps({ slots: "1" }), context, { print: false });
  const stop = events.indexOf("systemctl --user stop runnerbox@runnerbox.service");
  const removal = events.findIndex((event) => event.includes("virsh undefine"));
  assert.ok(stop !== -1 && stop < removal, "stopped before the VM was removed");
  assert.ok(events.some((event) => event.includes("Stopping the runners first, letting busy jobs finish, for up to 30 minutes.")));
});

test("--yes stops on a new size when the VM's config was edited, rather than change only the runners' limits", async (t) => {
  const { context, events, paths } = await standIn(t, [...EVERYTHING]);
  await runInit(steps, context, { print: false });
  const edited = JSON.parse(await readFile(paths.vmConfig, "utf8"));
  await writeFile(paths.vmConfig, JSON.stringify({ ...edited, network: { ...edited.network, address: "192.168.122.20" } }));
  const runnerConfig = await readFile(paths.runnerConfig, "utf8");

  events.length = 0;
  context.prompter.unattended = true;
  await assert.rejects(runInit(initSteps({ slots: "1" }), context, { print: false }), (error) => error instanceof InitStop && /the answers give the VM a new size/.test(error.message));
  assert.equal(await readFile(paths.runnerConfig, "utf8"), runnerConfig);
  assert.ok(!events.some((event) => event.includes("virsh undefine")));
});

test("a VM made by hand with create.sh after init's own launch never ran isn't taken for init's", async (t) => {
  const answers = [...EVERYTHING];
  const { context, events, paths } = await standIn(t, answers, { handMade: true });
  // A launch init recorded, and the marker a run of create.sh by hand leaves.
  await mkdir(paths.config, { recursive: true });
  await writeFile(paths.made, JSON.stringify({ v: 1, files: [], vm: { name: "runnerbox", pool: "default", network: "default", address: "192.168.122.10", launch: "a1b2c3d4", state: "launched" } }));
  await mkdir(paths.vmDir, { recursive: true });
  await writeFile(join(paths.vmDir, "started"), "by hand\n");
  await assert.rejects(runInit(steps, context, { print: false }), /init didn't make it, so init changes and removes none of it/);
  assert.ok(!events.some((event) => event.includes("virsh undefine")));
});

test("a config edited since init wrote it is kept on Enter and under --yes, and a rewrite keeps a .bak", async (t) => {
  const answers = [...EVERYTHING];
  const { context, events, paths } = await standIn(t, answers);
  await runInit(steps, context, { print: false });
  const edited = JSON.parse(await readFile(paths.runnerConfig, "utf8"));
  edited.runners.push({ ...edited.runners[0], name: "quick", label: "quick" });
  await writeFile(paths.runnerConfig, JSON.stringify(edited));

  events.length = 0;
  answers.push("");
  await runInit(initSteps({ label: "gpu-box" }), context, { print: false });
  assert.ok(events.some((event) => event.includes("It changed since init wrote it.")));
  assert.equal(JSON.parse(await readFile(paths.runnerConfig, "utf8")).runners.length, 2, "Enter keeps the edit");

  context.prompter.unattended = true;
  await runInit(initSteps({ label: "gpu-box" }), context, { print: false });
  assert.equal(JSON.parse(await readFile(paths.runnerConfig, "utf8")).runners.length, 2, "--yes keeps it too");

  context.prompter.unattended = false;
  answers.push("y");
  await runInit(initSteps({ label: "gpu-box" }), context, { print: false });
  const backups = (await readdir(dirname(paths.runnerConfig))).filter((name) => name.startsWith("runnerbox.json.") && name.endsWith(".bak"));
  assert.equal(backups.length, 1);
  assert.equal(JSON.parse(await readFile(join(dirname(paths.runnerConfig), backups[0] ?? ""), "utf8")).runners.length, 2);

  // The .bak is of init's own file, so undo takes it with the rest.
  answers.push("y");
  await undoInit(context);
  assert.equal(await fileExists(join(dirname(paths.runnerConfig), backups[0] ?? "")), false);
});

test("a runner that registers and exits at once isn't counted as listening", async (t) => {
  const { context } = await standIn(t, [...EVERYTHING], { runnerExits: true });
  await assert.rejects(runInit(steps, context, { print: false }), /No runner was listening after 10 minutes/);
});
