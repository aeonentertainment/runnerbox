import assert from "node:assert/strict";
import { test } from "node:test";
import { optionsAfterFailure, optionsAfterTyping, planSsh } from "./sshPlan.ts";

const failedOn = optionsAfterFailure({ kind: "ssh", host: "deploy@example", sshPort: 2222, remotePort: 4517, serverCommand: "node ~/runnerbox/runnerbox.js" });

test("with no options, a pairing uses the field's port and today's defaults, and fetches its code", () => {
  assert.deepEqual(planSsh({ host: "example", name: "example", sshPort: null }, null), {
    route: { kind: "ssh", host: "example", sshPort: null, remotePort: 4517, serverCommand: "node ~/runnerbox/runnerbox.js" },
    code: null,
  });
});

test("options from a failed pairing apply to that host only: another host gets the defaults, and the options go once the field names it", () => {
  const withCode = { ...failedOn, sshPort: "2200", serverCommand: "runnerbox", code: "ABCDE-FGHJK-LMNPQ-RSTUV" };
  assert.deepEqual(planSsh({ host: "deploy@example", name: "example", sshPort: null }, withCode), {
    route: { kind: "ssh", host: "deploy@example", sshPort: 2200, remotePort: 4517, serverCommand: "runnerbox" },
    code: "ABCDE-FGHJK-LMNPQ-RSTUV",
  });
  assert.deepEqual(planSsh({ host: "b", name: "b", sshPort: 22 }, withCode), {
    route: { kind: "ssh", host: "b", sshPort: 22, remotePort: 4517, serverCommand: "node ~/runnerbox/runnerbox.js" },
    code: null,
  });
  assert.equal(optionsAfterTyping(withCode, { host: "b", name: "b", sshPort: 22 }), null);
  assert.equal(optionsAfterTyping(withCode, null), null);
});

test("a port typed in the field becomes the options' SSH port, so the line under the field and the pairing name the same one", () => {
  const typed = { host: "deploy@example", name: "example", sshPort: 22 };
  const options = optionsAfterTyping(failedOn, typed);
  assert.equal(options?.sshPort, "22");
  const plan = planSsh(typed, options);
  assert.ok("route" in plan);
  assert.equal(plan.route.sshPort, 22);
  assert.equal(optionsAfterTyping(failedOn, { ...typed, sshPort: null }), failedOn);
});

test("a port that isn't one is refused before anything runs", () => {
  assert.deepEqual(planSsh({ host: "deploy@example", name: "example", sshPort: null }, { ...failedOn, remotePort: "70000" }), { problem: "Ports are whole numbers from 1 to 65535." });
  assert.deepEqual(planSsh({ host: "deploy@example", name: "example", sshPort: null }, { ...failedOn, sshPort: "ssh" }), { problem: "Ports are whole numbers from 1 to 65535." });
});
