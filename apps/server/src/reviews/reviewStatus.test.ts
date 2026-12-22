import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import { TestClock } from "effect/testing";
import * as RelayGitHub from "../github/RelayGitHub.ts";
import * as QueueConfig from "../runners/QueueConfig.ts";
import * as PostingCredential from "./PostingCredential.ts";
import type { Review } from "@runnerbox/contracts";
import { type CommitStatus, reviewing, settledStatus } from "./pullStatus.ts";
import * as ReviewStatus from "./ReviewStatus.ts";

// The statuses passes send, on a fake clock, against a stand-in for GitHub's status endpoint that
// takes them, fails with 502 (`down`), refuses them with 403 (`refused`), doesn't have the commit
// (404, `gone`) or won't take the status (422, `invalid`). While `hold` is on it answers nothing
// until `answer` lets the oldest held one go; `took` is what it answered, in that order.

const WAITING: CommitStatus = { state: "pending", description: "Waiting" };
const ANSWERS = { ok: 201, down: 502, refused: 403, gone: 404, invalid: 422 };
const sha = (index: number) => (0x2000 + index).toString(16).padStart(40, "0");
const head = (index: number) => ({ repo: "owner/name", number: index, sha: sha(index), base: "main" });

// A machine that isn't linked, so every status goes out with the owner's token.
const unlinked = Layer.succeed(RelayGitHub.RelayGitHub, { target: Effect.succeed(null), ready: () => Effect.fail("not_linked"), prove: () => Effect.fail("not_linked") });

async function start() {
  const github: { mode: keyof typeof ANSWERS; asks: number; said: Array<string>; took: Array<string>; hold: boolean; held: Array<() => void> } = { mode: "ok", asks: 0, said: [], took: [], hold: false, held: [] };
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      github.asks += 1;
      const description = String(JSON.parse(Buffer.concat(chunks).toString()).description);
      github.said.push(description);
      const answer = () => {
        if (github.mode === "ok") github.took.push(description);
        response.writeHead(ANSWERS[github.mode], { "content-type": "application/json" }).end("{}");
      };
      if (github.hold) github.held.push(answer);
      else answer();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const apiBase = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  const queue = QueueConfig.layerTest({ apiBase, reportEnvPath: "/nonexistent/report.env", timing: { pollMs: 50, slowMs: 200, maxBackoffMs: 400, idleMs: 200, checkMs: 20 } });
  const scope = Effect.runSync(Scope.make());
  const context = await Effect.runPromise(Layer.buildWithScope(Layer.mergeAll(TestClock.layer(), ReviewStatus.layer.pipe(Layer.provide(PostingCredential.layer), Layer.provide(unlinked), Layer.provide(queue))), scope));
  const run = <A>(effect: Effect.Effect<A>) => Effect.runPromise(effect.pipe(Effect.provide(context)));
  const statuses = Context.get(context, ReviewStatus.ReviewStatus);
  // One pass that saw `heads`, each with `status`, with the status on where `on` says, and every
  // open pull request read unless `whole` is false.
  const pass = async (heads: ReadonlyArray<ReturnType<typeof head>>, on = true, { whole = true, status = WAITING } = {}) => {
    for (const each of heads) await run(statuses.claim(each, status, false));
    await run(statuses.settle("token", heads, [], () => on, whole ? ["owner/name"] : []));
  };
  return {
    github,
    pass,
    set: (each: ReturnType<typeof head>, status: CommitStatus) => run(statuses.set(each, "token", status)),
    // A pass's word on one head, and a pass's end that saw `heads`, in that order.
    claim: (each: ReturnType<typeof head>, status: CommitStatus, reviewed = false) => run(statuses.claim(each, status, reviewed)),
    settle: (open: ReadonlyArray<ReturnType<typeof head>>, merged: ReadonlyArray<ReturnType<typeof head>>) => run(statuses.settle("token", open, merged, () => true, ["owner/name"])),
    later: (minutes: number) => run(TestClock.adjust(`${Math.round(minutes * 60_000)} millis`)),
    // Lets the oldest held answer go.
    answer: () => github.held.shift()?.(),
    forbidden: () => run(statuses.forbidden),
    close: async () => {
      for (const answer of github.held.splice(0)) answer();
      await Effect.runPromise(Scope.close(scope, Exit.void));
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

test("passes ask GitHub for at most 30 statuses a minute, however often they run", async () => {
  const subject = await start();
  try {
    const heads = Array.from({ length: 121 }, (_, index) => head(index));
    const asked: number[] = [];
    for (let minute = 0; minute < 5; minute += 1) {
      // Passes every few seconds, as pull request events run them, add nothing within the minute.
      for (let pass = 0; pass < 3; pass += 1) {
        await subject.pass(heads);
        asked.push(subject.github.asks);
      }
      await subject.later(1);
    }
    assert.deepEqual(asked, [30, 30, 30, 60, 60, 60, 90, 90, 90, 120, 120, 120, 121, 121, 121]);
  } finally {
    await subject.close();
  }
});

test("a first pass over a week of merged pull requests sets at most 20 of their statuses a minute, so an open pull request's is never held up", async () => {
  const subject = await start();
  try {
    const merged = Array.from({ length: 70 }, (_, index) => head(index));
    const opened = head(100);
    const asked: number[] = [];
    for (let minute = 0; minute < 5; minute += 1) {
      for (const each of merged) await subject.claim(each, WAITING);
      if (minute > 0) await subject.claim(opened, { state: "pending", description: "Open" });
      await subject.settle(minute > 0 ? [opened] : [], merged);
      asked.push(subject.github.asks);
      // An open pull request comes up within the first minute, after the merged ones had their share.
      if (minute === 0) {
        await subject.claim(opened, { state: "pending", description: "Open" });
        await subject.settle([opened], merged);
        asked.push(subject.github.asks);
      }
      await subject.later(1);
    }
    assert.deepEqual(asked, [20, 21, 41, 61, 71, 71]);
    assert.equal(subject.github.said[20], "Open");
  } finally {
    await subject.close();
  }
});

test("a status GitHub fails to set waits 1, 2, then 4 minutes before it's asked again, however many passes run", async () => {
  const subject = await start();
  try {
    subject.github.mode = "down";
    const asked: number[] = [];
    // A pass every half minute for eight minutes: asked at 0, 1, 3 and 7.
    for (let half = 0; half < 16; half += 1) {
      await subject.pass([head(0)]);
      asked.push(subject.github.asks);
      await subject.later(0.5);
    }
    assert.deepEqual(asked, [1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 3, 3, 3, 3, 4, 4]);
  } finally {
    await subject.close();
  }
});

test("a repository where GitHub refuses every status twice in a row isn't asked again until the status is turned off and on", async () => {
  const subject = await start();
  try {
    subject.github.mode = "refused";
    const heads = [head(0), head(1)];
    await subject.pass(heads);
    await subject.later(1);
    await subject.pass(heads);
    assert.deepEqual([subject.github.asks, await subject.forbidden()], [4, ["owner/name"]]);
    await subject.later(30);
    await subject.pass(heads);
    assert.equal(subject.github.asks, 4);

    subject.github.mode = "ok";
    await subject.pass(heads, false);
    await subject.pass(heads);
    assert.deepEqual([subject.github.asks, await subject.forbidden()], [6, []]);
  } finally {
    await subject.close();
  }
});

test("a pending status a pass set is settled for want of a pull request only once two fully read passes a minute apart missed it", async () => {
  const subject = await start();
  try {
    await subject.pass([head(1)]);
    assert.equal(subject.github.asks, 1);
    // A list that wasn't all read says nothing; a read one starts the count, and another seconds
    // later, as events run them, isn't a minute on.
    await subject.pass([], true, { whole: false });
    await subject.pass([]);
    await subject.later(10 / 60);
    await subject.pass([]);
    assert.equal(subject.github.asks, 1);
    // Back in the next list, as a pull request that moved between pages, it starts over.
    await subject.later(1);
    await subject.pass([head(1)]);
    await subject.pass([]);
    await subject.later(0.5);
    await subject.pass([]);
    assert.equal(subject.github.asks, 1);
    await subject.later(0.5);
    await subject.pass([]);
    assert.deepEqual(subject.github.said, ["Waiting", "Not reviewed: its pull request merged, closed, or moved to another commit or branch"]);
  } finally {
    await subject.close();
  }
});

test("a pending status on a head a review had a word on, which GitHub didn't take, isn't settled as not reviewed", async () => {
  const subject = await start();
  try {
    await subject.pass([head(1)]);
    subject.github.mode = "down";
    assert.equal(await subject.set(head(1), { state: "pending", description: "Reviewing" }), false);
    subject.github.mode = "ok";
    await subject.pass([]);
    await subject.later(1);
    await subject.pass([]);
    assert.deepEqual(subject.github.said, ["Waiting", "Reviewing", "Not settled: its pull request merged, closed, or moved to another commit or branch while this was pending"]);
  } finally {
    await subject.close();
  }
});

test("of an open and a merged pull request on one head and base, the open one's words show, and no merged one's word hides its error", async () => {
  const subject = await start();
  const merged = { ...head(1), number: 2, merged: true };
  try {
    // Neither reviewed: two pending words, the merged one's recorded first.
    await subject.claim(merged, { state: "pending", description: "Merged before its review" });
    await subject.claim(head(1), { state: "pending", description: "Not reviewed yet" });
    await subject.settle([head(1)], [merged]);
    await subject.claim(head(1), { state: "error", description: "Not reviewed: from a fork" });
    await subject.settle([head(1)], [merged]);
    await subject.claim(merged, { state: "success", description: "Reviewed after merging: nothing to fix" }, true);
    await subject.settle([head(1)], [merged]);
    assert.deepEqual(subject.github.said, ["Not reviewed yet", "Not reviewed: from a fork"]);
  } finally {
    await subject.close();
  }
});

test("a review pressed on a merged pull request while its pending status waits to be settled sets its own words, and no later pass changes them", async () => {
  const subject = await start();
  const merged: Review = { id: "r1", repo: "owner/name", number: 1, title: "t", author: "someone", branch: "b", base: "main", headSha: sha(1), additions: 1, deletions: 0, changedFiles: 1, state: "running", startedAt: "2020-01-01T00:00:00Z", finishedAt: null, model: "opus", costUsd: null, filesRead: 0, score: null, impact: null, reach: null, verdict: null, findings: [], problem: null, merged: true };
  try {
    await subject.pass([head(1)]);
    // It merged: the next fully read pass misses it, and the review starts before a minute is out.
    await subject.pass([]);
    await subject.set(head(1), reviewing(merged));
    await subject.later(1);
    await subject.pass([]);
    await subject.set(head(1), settledStatus({ ...merged, state: "done", score: 5 }) ?? reviewing(merged));
    for (let minute = 0; minute < 3; minute += 1) {
      await subject.later(1);
      await subject.pass([]);
    }
    assert.deepEqual(subject.github.said, ["Waiting", "Reviewing after merging", "Reviewed after merging: nothing to fix, confidence 5 of 5"]);
  } finally {
    await subject.close();
  }
});

// Until GitHub has been asked `count` times, or `done` settles, whichever is first.
const askedOr = async (github: { readonly said: ReadonlyArray<string> }, count: number, done: Promise<unknown>) => {
  let settled = false;
  void done.then(() => (settled = true));
  while (!settled && github.said.length < count) await new Promise((resolve) => setTimeout(resolve, 5));
};

const REVIEWING: CommitStatus = { state: "pending", description: "Reviewing" };

test("a pass leaves a context whose review status is in flight alone, so it goes out once and stays the review's, which a merge doesn't settle", async () => {
  const subject = await start();
  try {
    await subject.pass([head(1)]);
    subject.github.hold = true;
    const reviewing = subject.set(head(1), REVIEWING);
    await askedOr(subject.github, 2, reviewing);
    // A pass while it's in flight, which leaves a running review's pull request its own word: it
    // asks GitHub a third time, or ends without asking.
    const passing = subject.settle([head(1)], []);
    await askedOr(subject.github, 3, passing);
    // The review's answer first, so a copy the pass sent would be what was taken last.
    subject.github.hold = false;
    subject.answer();
    assert.equal(await reviewing, true);
    while (subject.github.held.length > 0) subject.answer();
    await passing;
    // Its pull request merges mid-review: two fully read passes a minute apart miss it.
    await subject.pass([]);
    await subject.later(1);
    await subject.pass([]);
    assert.deepEqual(subject.github.said, ["Waiting", "Reviewing"]);
  } finally {
    await subject.close();
  }
});

test("a review that ends while its first status is still in flight leaves GitHub on its result", async () => {
  const subject = await start();
  const done: CommitStatus = { state: "success", description: "Nothing to fix" };
  try {
    await subject.pass([head(1)]);
    subject.github.hold = true;
    const reviewing = subject.set(head(1), REVIEWING);
    await askedOr(subject.github, 2, reviewing);
    const passing = subject.settle([head(1)], []);
    await askedOr(subject.github, 3, passing);
    subject.github.hold = false;
    const ending = subject.set(head(1), done);
    subject.answer();
    assert.deepEqual([await reviewing, await ending], [true, true]);
    while (subject.github.held.length > 0) subject.answer();
    await passing;
    assert.deepEqual(subject.github.took, ["Waiting", "Reviewing", "Nothing to fix"]);
  } finally {
    await subject.close();
  }
});

test("a review's status GitHub didn't take, which a pass then set, is settled once its pull request closes, since the review won't settle it", async () => {
  const subject = await start();
  try {
    subject.github.mode = "down";
    assert.equal(await subject.set(head(1), REVIEWING), false);
    subject.github.mode = "ok";
    await subject.later(1);
    await subject.settle([head(1)], []);
    // It closes while the review runs, and the review, whose status GitHub never took, sets none as it ends.
    await subject.settle([], []);
    await subject.later(1);
    await subject.settle([], []);
    assert.deepEqual(subject.github.took, ["Reviewing", "Not settled: its pull request merged, closed, or moved to another commit or branch while this was pending"]);
  } finally {
    await subject.close();
  }
});

test("a review's result waits for a pass's status in flight on its context, then goes out", async () => {
  const subject = await start();
  const done: CommitStatus = { state: "success", description: "Nothing to fix" };
  try {
    await subject.claim(head(1), WAITING);
    subject.github.hold = true;
    const passing = subject.settle([head(1)], []);
    await askedOr(subject.github, 1, passing);
    const ending = subject.set(head(1), done);
    // Long enough for a second ask to reach the stand-in, were one sent.
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(subject.github.asks, 1);
    subject.github.hold = false;
    subject.answer();
    await passing;
    assert.equal(await ending, true);
    assert.deepEqual(subject.github.took, ["Waiting", "Nothing to fix"]);
  } finally {
    await subject.close();
  }
});

for (const mode of ["gone", "invalid"] as const) {
  test(`a status GitHub answers ${ANSWERS[mode]} for isn't asked for again, until the head should show another`, async () => {
    const subject = await start();
    try {
      subject.github.mode = mode;
      await subject.pass([head(1)]);
      for (let minute = 0; minute < 40; minute += 1) {
        await subject.later(1);
        await subject.pass([head(1)]);
      }
      assert.equal(subject.github.asks, 1);
      await subject.pass([head(1)], true, { status: { state: "pending", description: "Still waiting" } });
      assert.deepEqual(subject.github.said, ["Waiting", "Still waiting"]);
    } finally {
      await subject.close();
    }
  });
}
