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

type Server = Awaited<ReturnType<typeof startTestServer>>;
type Client = Effect.Success<ReturnType<typeof openSession>>["client"];

// A server with no fixtures, so its history is only what a test writes, and `rules` turned on.
// `on` is just after they were, so a job that finishes `on + ms` finished after.
async function withAlerts(rules: ReadonlyArray<AlertRule>, body: (context: { server: Server; on: number; call: <A, E>(use: (client: Client) => Effect.Effect<A, E>) => Promise<A>; fired: () => Promise<ReadonlyArray<string>> }) => Promise<void>) {
  const server = await startTestServer({ fixtures: false });
  const call = async <A, E>(use: (client: Client) => Effect.Effect<A, E>) => {
    const { code } = await server.createPairingCode(ALL_SCOPES);
    const { token } = await Effect.runPromise(pairWithCode(server.baseUrl, code, "app"));
    return Effect.runPromise(Effect.scoped(Effect.flatMap(openSession(server.baseUrl, token), ({ client }) => use(client))));
  };
  try {
    await call((client) => client["alerts.setRules"]({ rules }));
    const on = Date.now();
    // So jobs a test times just after `on` have finished by the time it checks.
    await new Promise((resolve) => setTimeout(resolve, 300));
    await body({ server, on, call, fired: async () => (await call((client) => client["alerts.status"]())).fired.map((alert) => alert.id) });
  } finally {
    await server.close();
  }
}

const job = (jobId: number, conclusion: string, completedAt: number, repo = "owner/name") => ({
  v: 1, repo, workflow: "ci", job: "test", jobId, runId: jobId, attempt: 1, branch: "main", conclusion, runner: "runner-1", labels: ["self-hosted"],
  createdAt: new Date(completedAt - 120_000).toISOString(), startedAt: new Date(completedAt - 60_000).toISOString(), completedAt: new Date(completedAt).toISOString(), steps: [],
});
const logOf = (server: Server, repo = "owner/name") => join(server.stateDir, `${repo.replace("/", "__")}.ndjson`);
const writeJobs = (server: Server, jobs: ReadonlyArray<ReturnType<typeof job>>, repo = "owner/name") => writeFile(logOf(server, repo), jobs.map((each) => `${JSON.stringify(each)}\n`).join(""));
const failedRule: AlertRule = { id: "failed", kind: "job_failed", enabled: true, repo: null, branch: null, job: null, threshold: null };
const HOUR_MS = 3_600_000;

test("a recent failure fires however many newer jobs passed after it", async () => {
  await withAlerts([failedRule], async ({ server, on, fired }) => {
    await writeJobs(server, [job(1, "failure", on + 1), ...Array.from({ length: 500 }, (_, index) => job(2 + index, "success", on + 2 + index / 10))]);
    await server.checkAlerts();
    assert.deepEqual(await fired(), ["failed:run:1"]);
  });
});

test("history that arrives late, all at once, fires only what finished since the rule was on and recently", async () => {
  await withAlerts([failedRule], async ({ server, on, fired }) => {
    await server.checkAlerts();
    // A repository's log appears with its backfill: failures from before the rule was on, newest
    // first, as a sync writes them, then one since.
    const old = Array.from({ length: 120 }, (_, index) => job(1 + index, "failure", on - 1_000 - index * 60_000));
    await writeJobs(server, [job(500, "failure", on + 1), ...old]);
    await server.checkAlerts();
    assert.deepEqual(await fired(), ["failed:run:500"]);
  });
});

test("a failure two hours old that arrives now isn't news, though the rule was on", async () => {
  await withAlerts([failedRule], async ({ server, on, fired }) => {
    // Checked each minute, three hours on a job that finished two hours earlier arrives.
    await server.checkAlertsLater(3 * HOUR_MS - 60_000);
    await writeJobs(server, [job(1, "failure", on + HOUR_MS)]);
    await server.checkAlertsLater(3 * HOUR_MS);
    assert.deepEqual(await fired(), []);
  });
});

test("a job whose finish isn't a real time, or is still to come, fires nothing and repeats nothing", async () => {
  await withAlerts([failedRule], async ({ server, on, fired }) => {
    const unreadable = { ...job(2, "failure", on + 2), completedAt: "not a time" };
    await writeJobs(server, [job(1, "failure", on + 1), unreadable, job(3, "failure", Date.now() + 2 * 24 * HOUR_MS)]);
    for (let pass = 0; pass < 3; pass += 1) await server.checkAlerts();
    assert.deepEqual(await fired(), ["failed:run:1"]);
  });
});

test("a job that ran for days fires when it finishes", async () => {
  await withAlerts([failedRule], async ({ server, on, fired }) => {
    await writeJobs(server, [{ ...job(1, "failure", on + 1), createdAt: new Date(on - 3 * 24 * HOUR_MS).toISOString() }]);
    await server.checkAlerts();
    assert.deepEqual(await fired(), ["failed:run:1"]);
  });
});

test("a history emptied and then restored fires nothing it fired before", async () => {
  await withAlerts([failedRule], async ({ server, on, fired }) => {
    // More than the 100 fired alerts kept, so the oldest is no longer among them.
    const failures = Array.from({ length: 101 }, (_, index) => job(1 + index, "failure", on + 1 + index));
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

test("a clock that jumps days ahead and back replays nothing", async () => {
  await withAlerts([failedRule], async ({ server, on, fired }) => {
    await writeJobs(server, [job(1, "failure", on + 1), job(2, "failure", on + 2)]);
    await server.checkAlerts();
    await server.checkAlertsLater(4 * 24 * HOUR_MS);
    await server.checkAlertsLater(4 * 24 * HOUR_MS + 60_000);
    await server.checkAlerts();
    assert.deepEqual((await fired()).toSorted(), ["failed:run:1", "failed:run:2"]);
  });
});

test("a rule turned off and on again fires nothing from before, and two rules with one ID send one alert", async () => {
  await withAlerts([failedRule, failedRule], async ({ server, on, call, fired }) => {
    await writeJobs(server, [job(1, "failure", on + 1)]);
    await server.checkAlerts();
    assert.deepEqual(await fired(), ["failed:run:1"]);
    await call((client) => client["alerts.setRules"]({ rules: [{ ...failedRule, enabled: false }] }));
    await server.checkAlerts();
    // It fails again while the rule is off.
    await writeJobs(server, [job(1, "failure", on + 1), job(2, "failure", Date.now())]);
    await call((client) => client["alerts.setRules"]({ rules: [failedRule] }));
    await server.checkAlerts();
    assert.deepEqual(await fired(), ["failed:run:1"]);
  });
});

test("a rule on one repository fires though another's log can't be read", { skip: process.getuid?.() === 0 && "root reads any file" }, async () => {
  await withAlerts([{ ...failedRule, repo: "owner/name" }, { ...failedRule, id: "anywhere" }], async ({ server, on, fired }) => {
    await writeJobs(server, [job(1, "failure", on + 1)]);
    await writeJobs(server, [job(2, "failure", on + 1, "owner/other")], "owner/other");
    await chmod(logOf(server, "owner/other"), 0o000);
    await server.checkAlerts();
    assert.deepEqual((await fired()).toSorted(), ["anywhere:run:1", "failed:run:1"]);
  });
});

test("a rule on reviews fires though the job logs can't be read, since it doesn't need them", { skip: process.getuid?.() === 0 && "root reads any file" }, async () => {
  await withAlerts([{ ...failedRule, id: "p1", kind: "review_p1" }], async ({ server, on, fired }) => {
    await writeJobs(server, [job(1, "failure", on + 1)]);
    await chmod(logOf(server), 0o000);
    const review: Review = {
      id: "review-1", repo: "owner/name", number: 7, title: "A change", author: "someone", branch: "fix/a", base: "main", headSha: "a".repeat(40), additions: 1, deletions: 1, changedFiles: 1,
      state: "done", startedAt: new Date(on).toISOString(), finishedAt: new Date(on + 1).toISOString(), model: "opus", costUsd: null, filesRead: 1, score: 3, impact: null, reach: null, verdict: null, problem: null,
      findings: [{ priority: "P1", title: "It breaks", path: "a.ts", startLine: 1, endLine: 2, body: "What goes wrong.", rule: null, code: [] }],
    };
    const dir = join(server.stateDir, ".server", "reviews", "owner", "name");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "7.json"), JSON.stringify({ v: 1, reviews: [review] }));
    await server.checkAlerts();
    assert.deepEqual(await fired(), ["p1:review:review-1"]);
  });
});
