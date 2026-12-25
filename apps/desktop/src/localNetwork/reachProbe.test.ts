import assert from "node:assert/strict";
import { createServer } from "node:net";
import { test } from "node:test";
import { answered, attempt, probeTarget, waitUntilReachable } from "./reachProbe.ts";

const target = { host: "example.local", port: 22 };
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const fast = { everyMs: 2, attemptMs: 50 };

test("the probe goes where ssh went: no user, no brackets, port 22 unless named", () => {
  assert.deepEqual(probeTarget("user@example.local", null), { host: "example.local", port: 22 });
  assert.deepEqual(probeTarget("[fe80::1%en0]", 2222), { host: "fe80::1%en0", port: 2222 });
  assert.equal(probeTarget("-oProxyCommand=sh", null), null);
  assert.equal(probeTarget("example.local", 0), null);
  assert.equal(probeTarget("user@", null), null);
});

test("it ends once, reached, on the first connect that gets an answer", async () => {
  const answers = [false, false, true];
  let tries = 0;
  const ends: boolean[] = [];
  waitUntilReachable(target, (reached) => ends.push(reached), { ...fast, forMs: 5_000, run: async () => answers[tries++] ?? true });
  await pause(100);
  assert.deepEqual(ends, [true]);
  assert.equal(tries, 3);
});

test("it gives up when its time is over, and says so once", async () => {
  let tries = 0;
  const ends: boolean[] = [];
  waitUntilReachable(target, (reached) => ends.push(reached), { ...fast, forMs: 30, run: async () => (tries++, false) });
  await pause(120);
  assert.deepEqual(ends, [false]);
  const after = tries;
  await pause(30);
  assert.equal(tries, after);
});

test("stopping ends the connect under way and calls nothing", async () => {
  let signal: AbortSignal | undefined;
  const ends: boolean[] = [];
  const stop = waitUntilReachable(target, (reached) => ends.push(reached), {
    ...fast,
    forMs: 5_000,
    run: (_target, given) => {
      signal = given;
      return new Promise((resolve) => given.addEventListener("abort", () => resolve(true)));
    },
  });
  await pause(10);
  stop();
  await pause(20);
  assert.equal(signal?.aborted, true);
  assert.deepEqual(ends, []);
});

test("a connect counts a listener or a refusal as an answer, and an unreachable host as none", async () => {
  const server = createServer((socket) => socket.destroy());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(typeof address === "object" && address !== null);
  const signal = new AbortController().signal;
  assert.equal(await attempt({ host: "127.0.0.1", port: address.port }, signal, 1_000), true);
  await new Promise((resolve) => server.close(resolve));
  // Nothing listens there now, so loopback refuses.
  assert.equal(await attempt({ host: "127.0.0.1", port: address.port }, signal, 1_000), true);
  const coded = (code: string) => Object.assign(new Error(code), { code });
  assert.equal(answered(coded("EHOSTUNREACH")), false);
  assert.equal(answered(new AggregateError([coded("EHOSTUNREACH"), coded("ECONNREFUSED")])), true);
});
