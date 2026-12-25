import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import type { SshRoute } from "@runnerbox/client-runtime";
import { comesForward } from "./comeForward.ts";
import type { ProbeTarget } from "./reachProbe.ts";
import { localNetworkWaits } from "./waits.ts";

const page = (id: number) => Object.assign(new EventEmitter(), { id });
const route = (host: string): SshRoute => ({ kind: "ssh", host, sshPort: null, remotePort: 4517, serverCommand: "runnerbox" });

const standIn = () => {
  const probed: ProbeTarget[] = [];
  const waits = localNetworkWaits({
    resolve: async ({ host }) => (host === "jumped" ? null : { host: `${host}.resolved`, port: 22 }),
    probe: (target) => (probed.push(target), () => undefined),
  });
  return { waits, probed };
};

test("a wait goes only to the machine the page's own ssh was just kept from, as ssh's config resolves it", async () => {
  const { waits, probed } = standIn();
  const one = page(1);
  assert.equal(waits.start(one, () => undefined), false);
  await waits.keptOff(one, route("first"));
  await waits.keptOff(one, route("second"));
  assert.equal(waits.canWait(1), true);
  assert.equal(waits.start(one, () => undefined), true);
  assert.deepEqual(probed, [{ host: "second.resolved", port: 22 }]);
  // Another page's failure gives this one nothing.
  assert.equal(waits.start(page(2), () => undefined), false);
});

test("through a jump host there's no wait, and a page that goes takes its machine with it", async () => {
  const { waits } = standIn();
  const one = page(1);
  await waits.keptOff(one, route("jumped"));
  assert.equal(waits.canWait(1), false);
  assert.equal(waits.start(one, () => undefined), false);
  await waits.keptOff(one, route("first"));
  one.emit("destroyed");
  assert.equal(waits.canWait(1), false);
});

test("the app comes forward only while runnerbox or System Settings is in front, or just after the press", async () => {
  let asked = 0;
  const frontmost = (app: string | null) => async () => (asked++, app);
  assert.equal(await comesForward({ appInFront: true, sincePressMs: 600_000, frontmost: frontmost(null) }), true);
  assert.equal(await comesForward({ appInFront: false, sincePressMs: 5_000, frontmost: frontmost(null) }), true);
  assert.equal(asked, 0);
  assert.equal(await comesForward({ appInFront: false, sincePressMs: 600_000, frontmost: frontmost("com.apple.systempreferences") }), true);
  assert.equal(await comesForward({ appInFront: false, sincePressMs: 600_000, frontmost: frontmost("com.example.mail") }), false);
});
