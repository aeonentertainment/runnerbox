import assert from "node:assert/strict";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { openSession, pairWithCode } from "@runnerbox/client-runtime";
import { ALL_SCOPES, type AlertRule, type AuthScope, type Review } from "@runnerbox/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { startTestServer } from "../testing/testServer.ts";

test("alert rules are saved by a session that may write and read back by one that may read", async () => {
  const server = await startTestServer({});
  const session = async <A, E>(scopes: ReadonlyArray<AuthScope>, use: (client: Effect.Success<ReturnType<typeof openSession>>["client"]) => Effect.Effect<A, E>) => {
    const { code } = await server.createPairingCode(scopes);
    const { token } = await Effect.runPromise(pairWithCode(server.baseUrl, code, "app"));
    return Effect.runPromise(Effect.scoped(Effect.flatMap(openSession(server.baseUrl, token), ({ client }) => Effect.exit(use(client)))));
  };
  const rule: AlertRule = { id: "a", kind: "job_failed", enabled: true, repo: "owner/name", branch: "main", job: null, threshold: null };
  try {
    const saved = await session(ALL_SCOPES, (client) => client["alerts.setRules"]({ rules: [rule] }));
    assert.ok(Exit.isSuccess(saved) && saved.value.canConfigure);
    const read = await session(["history:read"], (client) => client["alerts.status"]());
    assert.ok(Exit.isSuccess(read));
    assert.deepEqual([read.value.rules, read.value.canConfigure], [[rule], false]);
    const refused = await session(["history:read"], (client) => client["alerts.setRules"]({ rules: [] }));
    assert.ok(Exit.isFailure(refused) && /access:write/.test(Cause.pretty(refused.cause)));
  } finally {
    await server.close();
  }
});

// A server with no fixtures, so its history is only what a test writes.
async function withAlerts(rules: ReadonlyArray<AlertRule>, body: (context: { server: Awaited<ReturnType<typeof startTestServer>>; fired: () => Promise<ReadonlyArray<string>> }) => Promise<void>) {
  const server = await startTestServer({ fixtures: false });
  const session = async <A, E>(use: (client: Effect.Success<ReturnType<typeof openSession>>["client"]) => Effect.Effect<A, E>) => {
    const { code } = await server.createPairingCode(ALL_SCOPES);
    const { token } = await Effect.runPromise(pairWithCode(server.baseUrl, code, "app"));
    return Effect.runPromise(Effect.scoped(Effect.flatMap(openSession(server.baseUrl, token), ({ client }) => use(client))));
  };
  try {
    await session((client) => client["alerts.setRules"]({ rules }));
    // The first check only notes what's there.
    await server.checkAlerts();
    await body({ server, fired: async () => (await session((client) => client["alerts.status"]())).fired.map((alert) => alert.id) });
  } finally {
    await server.close();
  }
}

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const job = (jobId: number, conclusion: string, minutes: number) => ({
  v: 1, repo: "owner/name", workflow: "ci", job: "test", jobId, runId: jobId, attempt: 1, branch: "main", conclusion, runner: "runner-1", labels: ["self-hosted"],
  createdAt: minutesAgo(minutes + 2), startedAt: minutesAgo(minutes + 1), completedAt: minutesAgo(minutes), steps: [],
});
const writeJobs = (server: Awaited<ReturnType<typeof startTestServer>>, jobs: ReadonlyArray<ReturnType<typeof job>>) =>
  writeFile(join(server.stateDir, "owner__name.ndjson"), jobs.map((each) => `${JSON.stringify(each)}\n`).join(""));
const failedRule: AlertRule = { id: "failed", kind: "job_failed", enabled: true, repo: null, branch: null, job: null, threshold: null };

test("a failure fires however many newer jobs passed after it", async () => {
  await withAlerts([failedRule], async ({ server, fired }) => {
    await writeJobs(server, [job(1, "failure", 600), ...Array.from({ length: 500 }, (_, index) => job(2 + index, "success", 500 - index))]);
    await server.checkAlerts();
    assert.deepEqual(await fired(), ["failed:run:1"]);
  });
});

test("a history emptied and then restored fires nothing it fired before", async () => {
  await withAlerts([failedRule], async ({ server, fired }) => {
    // More than the 100 fired alerts kept, so the oldest is no longer among them.
    const failures = Array.from({ length: 101 }, (_, index) => job(1 + index, "failure", 200 - index));
    await writeJobs(server, failures);
    await server.checkAlerts();
    const first = await fired();
    await writeJobs(server, []);
    await server.checkAlerts();
    await writeJobs(server, failures);
    await server.checkAlerts();
    assert.deepEqual(await fired(), first);
  });
});

test("a rule on reviews fires though the job logs can't be read, since it doesn't need them", { skip: process.getuid?.() === 0 && "root reads any file" }, async () => {
  await withAlerts([{ ...failedRule, id: "p1", kind: "review_p1" }], async ({ server, fired }) => {
    await writeJobs(server, [job(1, "failure", 10)]);
    await chmod(join(server.stateDir, "owner__name.ndjson"), 0o000);
    const review: Review = {
      id: "review-1", repo: "owner/name", number: 7, title: "A change", author: "someone", branch: "fix/a", base: "main", headSha: "a".repeat(40), additions: 1, deletions: 1, changedFiles: 1,
      state: "done", startedAt: minutesAgo(5), finishedAt: minutesAgo(4), model: "opus", costUsd: null, filesRead: 1, score: 3, impact: null, reach: null, verdict: null, problem: null,
      findings: [{ priority: "P1", title: "It breaks", path: "a.ts", startLine: 1, endLine: 2, body: "What goes wrong.", rule: null, code: [] }],
    };
    const dir = join(server.stateDir, ".server", "reviews", "owner", "name");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "7.json"), JSON.stringify({ v: 1, reviews: [review] }));
    await server.checkAlerts();
    assert.deepEqual(await fired(), ["p1:review:review-1"]);
  });
});
