import assert from "node:assert/strict";
import { test } from "node:test";
import { GitHubRefused } from "../github/github-refused.ts";
import type { Removal } from "../github/runner-registration.ts";
import { removeWaiting } from "./remove-waiting.ts";
import { createRunnerRemoval } from "./runner-removal.ts";

// A monotonic clock whose timers fire in order once everything they started has settled, and a
// runner whose removals answer in turn: a Removal, or an Error thrown, each after `takesMs`, as a
// request that hangs until its timeout does.
function world() {
  const clock = { now: 0 };
  const timers: { at: number; fire: () => void }[] = [];
  const monotonic = () => clock.now;
  const after = (ms: number) => new Promise<void>((resolve) => timers.push({ at: clock.now + ms, fire: resolve }));
  const runner = (runnerId: number, answers: Array<Removal | Error>, takesMs = 0) => {
    const calls: number[] = [];
    const release = async (_runnerId: number, signal: AbortSignal) => {
      calls.push(clock.now);
      await Promise.race([after(takesMs), new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }))]);
      const answer = answers.shift() ?? new Error("GitHub returned 502");
      if (answer instanceof Error) throw answer;
      return answer;
    };
    return { calls, removal: createRunnerRemoval(runnerId, { release, monotonic }) };
  };
  const lines: string[] = [];
  const drain = { wait: after, monotonic, log: (line: string) => void lines.push(line) };
  // Runs `work` to its end, moving the clock from one timer to the next.
  const run = async (work: Promise<void>) => {
    let finished = false;
    void work.finally(() => (finished = true));
    for (;;) {
      await new Promise((resolve) => setImmediate(resolve));
      if (finished) return work;
      timers.sort((a, b) => a.at - b.at);
      const next = timers.shift();
      if (!next) return work;
      clock.now = Math.max(clock.now, next.at);
      next.fire();
    }
  };
  return { clock, runner, drain, lines, run };
}

test("a drain tries a failed removal again, and leaves a busy or gone runner after one answer", async () => {
  const { runner, drain, lines, run } = world();
  const flaky = runner(1, [new Error("GitHub returned 502"), "removed"]);
  const busy = runner(2, ["busy"]);
  const gone = runner(3, ["gone"]);
  await run(removeWaiting([flaky.removal, busy.removal, gone.removal], drain));
  assert.deepEqual([flaky.calls, busy.calls, gone.calls], [[0, 15_000], [0], [0]]);
  assert.ok(lines.includes("removed runner 1") && lines.includes("runner 2 is running a job, which finishes first"));
});

test("a drain waits as long as GitHub asks, and its two minutes count the requests that hang", async () => {
  const limited = world();
  const refused = new GitHubRefused("GitHub returned 403", 60_000);
  const asked = limited.runner(1, [refused, refused, refused, refused]);
  await limited.run(removeWaiting([asked.removal], limited.drain));
  assert.deepEqual(asked.calls, [0, 60_000, 120_000]);

  // Through serve, a request can take a minute before it fails.
  const slow = world();
  const hanging = slow.runner(1, [], 60_000);
  // The slot's clean-up at exit asks the same removal while the drain's last request hangs.
  let cleanedUpAt = 0;
  const cleanUp = slow.drain.wait(80_000).then(async () => {
    await hanging.removal.attempt();
    cleanedUpAt = slow.clock.now;
  });
  await slow.run(Promise.all([removeWaiting([hanging.removal], slow.drain), cleanUp]).then(() => {}));
  assert.deepEqual(hanging.calls, [0, 75_000]);
  assert.equal(slow.clock.now, 120_000, "the last request is aborted at the deadline");
  assert.equal(cleanedUpAt, 120_000, "and so is everyone waiting on it");
  assert.match(slow.lines.at(-1) ?? "", /could not remove runner 1, so it may take one more job/);
});

test("everything asking for one runner's removal shares its request and GitHub's wait", async () => {
  const { runner, clock, run } = world();
  const { calls, removal } = runner(1, [new GitHubRefused("GitHub returned 403", 60_000), "removed"]);
  let both: Awaited<ReturnType<typeof removal.attempt>>[] = [];
  await run(Promise.all([removal.attempt(), removal.attempt()]).then((answers) => void (both = answers)));
  const [watcher, drain] = both;
  assert.deepEqual(watcher, drain);
  assert.equal(calls.length, 1, "one request for both");
  clock.now = 1_000;
  assert.deepEqual(await removal.attempt(), { failed: "waiting as long as GitHub asked", retryInMs: 59_000, sent: false });
  assert.equal(calls.length, 1, "none sooner than GitHub asked");
  clock.now = 60_000;
  let last: unknown;
  await run(removal.attempt().then((answer) => void (last = answer)));
  assert.equal(last, "removed");
  assert.equal(await removal.attempt(), "removed");
  assert.equal(calls.length, 2, "and none once it's gone");
});
