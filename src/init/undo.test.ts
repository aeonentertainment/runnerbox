import assert from "node:assert/strict";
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
  assert.match(removed.find((event) => event.startsWith("stream")) ?? "", /virsh nwfilter-undefine 'runnerbox-isolated'/);
  assert.equal(machine.active, false);
  for (const path of [paths.token, paths.runnerConfig, paths.vmDir, paths.key, paths.answers]) assert.equal(await fileExists(path), false, path);

  events.length = 0;
  await undoInit(context);
  assert.ok(events.includes("say Nothing runnerbox init made is here."));
});
