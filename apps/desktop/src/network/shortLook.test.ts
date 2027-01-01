import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { test } from "node:test";
import { browse } from "./browser.ts";
import { shortLook } from "./shortLook.ts";

// A stand-in dns-sd that announces `example-2` and then runs until it's stopped.
function dnsSd() {
  const started: ChildProcess[] = [];
  const line = "20:48:33.185  Add        2   4 local.               _runnerbox._tcp.     example-2\n";
  const run = () => {
    const child = spawn(process.execPath, ["-e", `process.stdout.write(${JSON.stringify(line)}); setInterval(() => {}, 1000);`], { stdio: ["ignore", "pipe", "ignore"] });
    started.push(child);
    return child;
  };
  return { started, browse: (onHosts: (hosts: ReadonlyArray<string>) => void) => browse(onHosts, { platform: "darwin", localOnly: true, run }) };
}
const exited = (child: ChildProcess) => new Promise<void>((resolve) => (child.exitCode !== null || child.signalCode !== null ? resolve() : child.once("exit", () => resolve())));

test("looks that overlap share one browse, which ends on time, and its answer stands a while before another browse", async () => {
  const fake = dnsSd();
  let clock = 0;
  const look = shortLook(fake.browse, { lookMs: 300, freshMs: 60_000 }, () => clock);
  const live = new AbortController().signal;
  assert.deepEqual(await Promise.all([look(live), look(live)]), [["example-2.local"], ["example-2.local"]]);
  assert.equal(fake.started.length, 1);
  await exited(fake.started[0]!);
  clock = 59_000;
  assert.deepEqual(await look(live), ["example-2.local"]);
  assert.equal(fake.started.length, 1);
  clock = 61_000;
  await look(live);
  assert.equal(fake.started.length, 2);
});

test("a browse stops as soon as no look waits for it, and a look already stopped starts none", async () => {
  const fake = dnsSd();
  const look = shortLook(fake.browse, { lookMs: 60_000, freshMs: 60_000 });
  const [one, two] = [new AbortController(), new AbortController()];
  const looks = [look(one.signal), look(two.signal)];
  for (const at = Date.now(); fake.started.length === 0; await new Promise((resolve) => setTimeout(resolve, 20))) if (Date.now() - at > 10_000) assert.fail("no browse started");
  one.abort();
  assert.equal(fake.started[0]!.exitCode, null, "another look still waits");
  two.abort();
  assert.deepEqual(await Promise.all(looks), [[], []]);
  await exited(fake.started[0]!);
  // Nothing was kept from the browse that stopped, and an aborted look browses nothing.
  assert.deepEqual(await look(one.signal), []);
  assert.equal(fake.started.length, 1);
});
