import assert from "node:assert/strict";
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { loadLauncherConfig } from "../launcher/launcher-config.ts";
import { loadVmConfig } from "../vm/vm-config.ts";
import { fileExists } from "./file-exists.ts";
import { InitStop } from "./init-stop.ts";
import { initSteps } from "./init-steps.ts";
import { runInit } from "./run-init.ts";
import { standIn } from "./testing/stand-in.ts";

const steps = initSteps({});
// Yes to the fixes; every suggestion: the clone's repository, the label, the size, the count; a
// token; yes to create.sh; yes to runnerbox-dev.
const EVERYTHING = ["", "", "", "", "", "good-token", "", ""];
const changes = (events: string[]) => events.filter((event) => /^(root|sudo|stream|systemctl|serve)/.test(event));

test("every question, the token and each yes come first; then the machine is fixed, the VM and images built, and the service started, in that order", async (t) => {
  const { context, events, paths } = await standIn(t, [...EVERYTHING]);
  await runInit(steps, context, { print: false });

  const lastQuestion = events.findLastIndex((event) => event.startsWith("ask "));
  const firstChange = events.findIndex((event) => /^(root|stream|systemctl)/.test(event));
  assert.ok(lastQuestion < firstChange, "nothing changes before the last question");
  assert.ok(events.some((event) => event.includes("The rest usually takes 14 to 53 minutes and asks nothing.")));
  assert.deepEqual(
    changes(events).map((event) => event.replace(/^(stream \S+).*(create\.sh|runnerbox-\w+).*$/, "$1 $2").replace(/^(systemctl --user \S+).*$/, "$1")),
    ["sudo", "root vm-tools", "stream bash create.sh", "stream bash runnerbox-base", "stream bash runnerbox-dev", "systemctl --user daemon-reload", "systemctl --user enable", "systemctl --user restart"],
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

test("stopped halfway, a second run asks only the failed step's yes again and goes on from there", async (t) => {
  const answers = [...EVERYTHING];
  const { context, events, machine } = await standIn(t, answers, { createExit: 1 });
  await assert.rejects(runInit(steps, context, { print: false }), /^Error: "Create the VM" failed: create\.sh exited with 1\. Its last lines:\nAlready exists: VM runnerbox\.\nRun runnerbox init again to continue from there\.$/);
  assert.ok(machine.fixed, "the fixes before it ran");
  events.length = 0;

  machine.createExit = 0;
  answers.push("");
  await runInit(steps, context, { print: false });
  assert.deepEqual(events.filter((event) => event.startsWith("ask ")).map((event) => event.slice(4)), ["Run create.sh when the questions are done?"]);
  assert.ok(!events.some((event) => /^(root|sudo)/.test(event)));
  assert.ok(machine.active);
});

test("a public repository is refused before anything is written or run", async (t) => {
  const { context, events, paths } = await standIn(t, [...EVERYTHING], { anonymous: 200 });
  await assert.rejects(runInit(steps, context, { print: false }), (error) => error instanceof InitStop && /owner\/name is public/.test(error.message));
  assert.deepEqual(changes(events), ["sudo"]);
  assert.deepEqual(await readdir(paths.config), ["init.json"]);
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

test("an org that serve's App reaches registers through it, with no token asked for", async (t) => {
  const { context, events, paths } = await standIn(t, ["", "acme", "", "", "", "", "", ""], { app: true });
  await runInit(steps, context, { print: false });
  const config = await loadLauncherConfig(paths.runnerConfig);
  assert.deepEqual([config.githubApp, config.tokenFile], [true, undefined]);
  assert.ok(!events.some((event) => event.startsWith("ask Paste the token")));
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
  for (const expected of [/'\/usr\/bin\/node' '\/opt\/runnerbox\/runnerbox\.js' setup fix --needed/, /create\.sh/, /docker build -t .*runnerbox-base/, /systemctl --user enable --now runnerbox@runnerbox\.service/]) {
    assert.match(commands, expected);
  }
  assert.ok(await fileExists(paths.runnerConfig));
});
