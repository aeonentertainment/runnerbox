import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileExists } from "./file-exists.ts";
import { InitStop } from "./init-stop.ts";
import { initSteps } from "./init-steps.ts";
import { runInit } from "./run-init.ts";
import { standIn } from "./testing/stand-in.ts";
import { undoInit } from "./undo.ts";

const EVERYTHING = ["", "", "", "", "", "good-token", "", ""];

test("undo lists what init made and removes nothing without a yes, then all of it with one, the service first", async (t) => {
  const answers = [...EVERYTHING];
  const { context, events, paths, machine } = await standIn(t, answers);
  await runInit(initSteps({}), context, { print: false });
  events.length = 0;

  answers.push("");
  await assert.rejects(undoInit(context), InitStop);
  const listed = events.filter((event) => event.startsWith("say   ")).map((event) => event.slice(6));
  assert.equal(listed.length, 9, "the service, the VM and seven files");
  assert.match(listed[0] ?? "", /^the service runnerbox@runnerbox\.service, stopped and disabled/);
  assert.match(listed[1] ?? "", /^the VM runnerbox, .*virsh undefine 'runnerbox'/s);
  assert.ok(await fileExists(paths.token), "a no removes nothing");

  events.length = 0;
  answers.push("y");
  await undoInit(context);
  const removed = events.filter((event) => /^(systemctl|stream)/.test(event));
  assert.match(removed[0] ?? "", /^systemctl --user disable --now runnerbox@runnerbox\.service$/);
  assert.match(removed.find((event) => event.startsWith("stream")) ?? "", /^stream bash -c .*virsh nwfilter-undefine 'runnerbox-isolated'/s);
  assert.equal(machine.active, false);
  for (const path of [paths.token, paths.runnerConfig, paths.vmDir, paths.key, paths.answers, paths.made]) assert.equal(await fileExists(path), false, path);
  assert.ok(events.includes("say Removed."));

  events.length = 0;
  await undoInit(context);
  assert.ok(events.includes("say Nothing runnerbox init made is here."));
});

test("a drop-in a person added beside init's stays, with its folder", async (t) => {
  const answers = [...EVERYTHING];
  const { context, paths } = await standIn(t, answers);
  const theirs = join(paths.units, "runnerbox@runnerbox.service.d", "theirs.conf");
  await mkdir(dirname(theirs), { recursive: true });
  await writeFile(theirs, "[Service]\nEnvironment=A=1\n");
  await runInit(initSteps({}), context, { print: false });
  answers.push("y");
  await undoInit(context);
  assert.ok(await fileExists(theirs));
  assert.equal(await fileExists(join(dirname(theirs), "init.conf")), false);
});

test("a file a person made, which init was told to keep, isn't init's to remove", async (t) => {
  // Yes to the fixes, the four suggestions, the token, create.sh; keep the hand-made runner
  // config; yes to runnerbox-dev.
  const answers = ["", "", "", "", "", "good-token", "", "", "n"];
  const { context, paths } = await standIn(t, answers);
  await mkdir(dirname(paths.runnerConfig), { recursive: true });
  const handMade = `${JSON.stringify({ name: "runnerbox", note: "mine" })}\n`;
  await writeFile(paths.runnerConfig, handMade);
  await runInit(initSteps({}), context, { print: false }).catch(() => {});

  answers.push("y");
  await undoInit(context);
  assert.equal(await readFile(paths.runnerConfig, "utf8"), handMade);
});

test("a removal that fails stops there, says what's left, and doesn't say it removed it all", async (t) => {
  const answers = [...EVERYTHING];
  const { context, events, paths } = await standIn(t, answers);
  await runInit(initSteps({}), context, { print: false });
  const run = context.system.run;
  context.system.run = async (command, args) => (command === "systemctl" && args[1] === "disable" ? { code: 1, stdout: "", stderr: "Failed to connect to bus" } : run(command, args));
  events.length = 0;

  answers.push("y");
  await assert.rejects(undoInit(context), /^Error: Couldn't remove the service .*Failed to connect to bus\nStill here:\n {2}the service .*\n {2}the VM runnerbox.*\nRun init --undo again once that's fixed\.$/s);
  assert.ok(!events.includes("say Removed."));
  assert.ok(await fileExists(paths.token));
});

test("a login from before the libvirt group removes the VM through sg, with bash named, since sg hands its command to sh", async (t) => {
  const answers = [...EVERYTHING];
  const { context, events } = await standIn(t, answers, { sessionGroups: false });
  await runInit(initSteps({}), context, { print: false });
  events.length = 0;
  answers.push("y");
  await undoInit(context);
  assert.ok(events.some((event) => /^stream sg libvirt -c 'bash' '-c' 'set -euo pipefail/.test(event)));
});
