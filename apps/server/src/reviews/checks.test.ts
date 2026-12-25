import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ServerPaths from "../config/ServerPaths.ts";
import * as StateLogs from "../history/StateLogs.ts";
import * as QueueConfig from "../runners/QueueConfig.ts";
import * as PullChecks from "./PullChecks.ts";

const TOKEN = "not-a-real-token";
const TIMING = { pollMs: 50, slowMs: 300, maxBackoffMs: 400, idleMs: 200, checkMs: 20 };
const SHA = "f".repeat(40);
const commit = { repo: "owner/name", headSha: SHA };

const job = (name: string, conclusion: string | null, { run = 5, attempt = 1, workflow = "ci" } = {}) => ({
  run_id: run,
  run_attempt: attempt,
  workflow_name: workflow,
  name,
  status: conclusion === null ? "in_progress" : "completed",
  conclusion,
  started_at: "2026-11-15T10:00:00Z",
  completed_at: conclusion === null ? null : "2026-11-15T10:02:00Z",
});
// One run, each of its own workflow unless `workflowId` says otherwise, set off by the pull request.
const run = (id: number, status: string, conclusion: string | null, { attempt = 1, name = "ci", headSha = SHA, workflowId = id, event = "pull_request" } = {}) => ({ id, run_attempt: attempt, name, workflow_id: workflowId, event, head_sha: headSha, status, conclusion });
const runs = (...listed: ReadonlyArray<ReturnType<typeof run>>) => ({ total_count: listed.length, workflow_runs: listed });
const pageOf = (path: string) => Number(new URL(path, "http://x").searchParams.get("page") ?? "1");

type Reply = (path: string) => { status?: number; headers?: Record<string, string>; body: unknown };
type Use = (checks: typeof PullChecks.PullChecks.Service, asked: ReadonlyArray<string>) => Effect.Effect<void>;

// A stand-in for GitHub answering with `reply`, and PullChecks pointed at it over the state
// directory `stateDir`, whose job history it reads.
const withGitHubIn = async (stateDir: string, reply: Reply, use: Use) => {
  const asked: string[] = [];
  const server = createServer((request, response) => {
    const path = request.url ?? "";
    asked.push(path);
    const { status = 200, headers = {}, body } = reply(path);
    response.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(body));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const apiBase = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  const layer = PullChecks.layer.pipe(Layer.provide(StateLogs.layer), Layer.provide(ServerPaths.layer(stateDir)), Layer.provide(QueueConfig.layerTest({ apiBase, reportEnvPath: "/nonexistent/report.env", timing: TIMING })));
  try {
    await Effect.runPromise(Effect.gen(function* () { yield* use(yield* PullChecks.PullChecks, asked); }).pipe(Effect.provide(layer)));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(stateDir, { recursive: true, force: true });
  }
};
const withGitHub = async (reply: Reply, use: Use) => withGitHubIn(await mkdtemp(join(tmpdir(), "runnerbox-checks-")), reply, use);

// Where the pull request would stand, as the web reads it, from the checks that decide.
const standing = (all: ReadonlyArray<{ readonly state: string; readonly decides?: false }>) => {
  const checks = all.filter((check) => check.decides !== false);
  return checks.some((check) => check.state === "failed") ? "fix" : checks.some((check) => check.state === "running" || check.state === "waiting") ? "going" : "safe";
};
// The standing of `commit` after one look at GitHub answering `reply`.
const standingOf = (reply: Reply) => {
  let seen = "";
  return withGitHub(reply, (checks) =>
    Effect.gen(function* () {
      seen = standing((yield* checks.of([commit], TOKEN, 1))(commit));
    }),
  ).then(() => seen);
};
const jobsReply = (path: string) => path.includes("/jobs");

test("the runs decide: queued with no jobs, running with every job passing, failed with no jobs, cancelled, and passed", async () => {
  const jobs = (passing: boolean) => ({ total_count: passing ? 1 : 0, jobs: passing ? [job("test", "success")] : [] });
  assert.equal(await standingOf((path) => ({ body: jobsReply(path) ? jobs(false) : runs(run(5, "queued", null)) })), "going");
  assert.equal(await standingOf((path) => ({ body: jobsReply(path) ? jobs(true) : runs(run(5, "in_progress", null)) })), "going");
  assert.equal(await standingOf((path) => ({ body: jobsReply(path) ? jobs(false) : runs(run(5, "completed", "failure")) })), "fix");
  assert.equal(await standingOf((path) => ({ body: jobsReply(path) ? jobs(true) : runs(run(5, "completed", "cancelled")) })), "fix");
  assert.equal(await standingOf((path) => ({ body: jobsReply(path) ? jobs(true) : runs(run(5, "completed", "success")) })), "safe");
});

test("a list of runs that isn't whole, or names another head, is never safe", async () => {
  const passed = { total_count: 1, jobs: [job("test", "success")] };
  assert.equal(await standingOf((path) => ({ body: jobsReply(path) ? passed : { total_count: 150, workflow_runs: [run(5, "completed", "success")] } })), "going", "the count says more");
  assert.equal(await standingOf((path) => ({ body: jobsReply(path) ? passed : runs(run(5, "completed", "success", { headSha: "e".repeat(40) })) })), "going", "another head");
  assert.equal(await standingOf((path) => (jobsReply(path) ? { body: passed } : { status: 500, body: {} })), "going", "no list at all");
});

test("more than a page of runs: a failure on the second page shows", async () => {
  const all = Array.from({ length: 150 }, (_, index) => run(index + 1, "completed", index === 120 ? "failure" : "success"));
  assert.equal(
    await standingOf((path) => ({ body: jobsReply(path) ? { total_count: 0, jobs: [] } : { total_count: 150, workflow_runs: all.slice((pageOf(path) - 1) * 100, pageOf(path) * 100) } })),
    "fix",
  );
});

test("jobs name what happened, and jobs not listed are said without changing where it stands", async () => {
  await withGitHub(
    (path) => ({ body: jobsReply(path) ? { total_count: 150, jobs: pageOf(path) === 1 ? [job("lint", "success")] : [] } : runs(run(5, "completed", "success")) }),
    (checks) =>
      Effect.gen(function* () {
        const shown = (yield* checks.of([commit], TOKEN, 1))(commit);
        assert.deepEqual(shown.map((check) => check.name), ["149 more jobs GitHub didn't list", "lint"]);
        assert.equal(standing(shown), "safe");
      }),
  );
  await withGitHub(
    (path) => ({ body: jobsReply(path) ? { total_count: 150, jobs: Array.from({ length: pageOf(path) === 1 ? 100 : 50 }, (_, index) => job(`job ${(pageOf(path) - 1) * 100 + index}`, index === 20 && pageOf(path) === 2 ? "failure" : "success")) } : runs(run(5, "completed", "failure")) }),
    (checks) =>
      Effect.gen(function* () {
        const failed = (yield* checks.of([commit], TOKEN, 1))(commit).filter((check) => check.state === "failed");
        assert.deepEqual(failed.map((check) => check.name), ["job 120"], "the failed job on page two is named, and stands for the run");
      }),
  );
});

test("same-named jobs of two workflows both show, so one's failure isn't hidden by the other's pass", async () => {
  await withGitHub(
    (path) => ({
      body: path.includes("/runs/5/") ? { total_count: 1, jobs: [job("test", "failure")] } : path.includes("/runs/6/") ? { total_count: 1, jobs: [job("test", "success", { run: 6 })] } : runs(run(5, "completed", "failure"), run(6, "completed", "success")),
    }),
    (checks) =>
      Effect.gen(function* () {
        assert.deepEqual((yield* checks.of([commit], TOKEN, 1))(commit).map((check) => [check.name, check.state]), [["test", "failed"], ["test (2)", "passed"]]);
      }),
  );
});

test("an ended attempt's jobs are read once, a running one's each look, and a re-run is its own attempt", async () => {
  let current = run(5, "completed", "success");
  await withGitHub(
    (path) => ({ body: jobsReply(path) ? { total_count: 1, jobs: [job("test", path.includes("/attempts/2/") ? null : "success", { attempt: path.includes("/attempts/2/") ? 2 : 1 })] } : runs(current) }),
    (checks, asked) =>
      Effect.gen(function* () {
        const jobsAsked = () => asked.filter(jobsReply).length;
        assert.equal(standing((yield* checks.of([commit], TOKEN, 1))(commit)), "safe");
        yield* checks.of([commit], TOKEN, 2);
        assert.equal(jobsAsked(), 1);
        current = run(5, "in_progress", null, { attempt: 2 });
        assert.equal(standing((yield* checks.of([commit], TOKEN, 3))(commit)), "going");
        yield* checks.of([commit], TOKEN, 4);
        assert.equal(jobsAsked(), 3);
      }),
  );
});

test("a repository GitHub refuses waits without hiding the next one, and a spent budget or a wait GitHub names stops the asking", async () => {
  const refused = { repo: "owner/refused", headSha: "a".repeat(40) };
  const fine = { repo: "owner/name", headSha: SHA };
  const answer = (path: string) => ({ body: jobsReply(path) ? { total_count: 1, jobs: [job("test", "failure")] } : runs(run(5, "completed", "failure")) });
  await withGitHub(
    (path) => (path.includes("owner/refused") ? { status: 403, body: { message: "Resource not accessible by integration" } } : answer(path)),
    (checks) =>
      Effect.gen(function* () {
        const checksOf = yield* checks.of([refused, fine], TOKEN, 1);
        assert.equal(standing(checksOf(refused)), "going");
        assert.equal(standing(checksOf(fine)), "fix");
      }),
  );
  await withGitHub(
    (path) => (path.includes("owner/refused") ? { status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-limit": "5000", "x-ratelimit-reset": "9999999999" }, body: { message: "API rate limit exceeded" } } : answer(path)),
    (checks, asked) =>
      Effect.gen(function* () {
        yield* checks.of([refused, fine], TOKEN, 1);
        assert.ok(!asked.some((path) => path.includes("owner/name")));
      }),
  );
  await withGitHub(
    () => ({ status: 429, headers: { "retry-after": "120" }, body: {} }),
    (checks, asked) =>
      Effect.gen(function* () {
        yield* checks.of([fine], TOKEN, 1);
        const before = asked.length;
        assert.equal(standing((yield* checks.of([fine], TOKEN, 2))(fine)), "going");
        assert.equal(asked.length, before, "the next look waits out the 120 seconds");
      }),
  );
});

test("history that holds a whole ended run names its jobs without asking; one without a count, or with part of the run, is read from GitHub", async () => {
  for (const runJobs of [1, 150, undefined]) {
    const stateDir = await mkdtemp(join(tmpdir(), "runnerbox-checks-history-"));
    const record = { v: 1, repo: "owner/name", workflow: "ci", job: "lint", jobId: 1, runId: 5, attempt: 1, branch: "main", headSha: SHA, ...(runJobs === undefined ? {} : { runJobs }), conclusion: "success", runner: "example-1", labels: ["example-linux"], createdAt: new Date().toISOString(), startedAt: new Date().toISOString(), completedAt: new Date().toISOString(), steps: [] };
    await writeFile(join(stateDir, "owner__name.ndjson"), `${JSON.stringify(record)}\n`);
    await withGitHubIn(
      stateDir,
      (path) => ({ body: jobsReply(path) ? { total_count: 2, jobs: [job("lint", "success"), job("test", "success")] } : runs(run(5, "completed", "success")) }),
      (checks, asked) =>
        Effect.gen(function* () {
          const names = (yield* checks.of([commit], TOKEN, 1))(commit).map((check) => check.name);
          assert.deepEqual([names, asked.filter(jobsReply).length], runJobs === 1 ? [["lint"], 0] : [["lint", "test"], 1], `runJobs ${runJobs}`);
        }),
    );
  }
});

test("a run's conclusion alone decides: a job still shown running, or a failure the workflow allows, is shown without counting", async () => {
  for (const shownJob of [job("test", null), job("lint", "failure")]) {
    await withGitHub(
      (path) => ({ body: jobsReply(path) ? { total_count: 1, jobs: [shownJob] } : runs(run(5, "completed", "success")) }),
      (checks) =>
        Effect.gen(function* () {
          const shown = (yield* checks.of([commit], TOKEN, 1))(commit);
          assert.equal(standing(shown), "safe");
          assert.ok(shown.some((check) => check.name === shownJob.name && check.decides === false), "the job still shows, without counting");
        }),
    );
  }
});

test("of one workflow's runs for one trigger the newest stands, and runs the pull request didn't set off don't count", async () => {
  // A run a concurrency group cancelled, beside the one that replaced it and passed.
  assert.equal(await standingOf((path) => ({ body: jobsReply(path) ? { total_count: 0, jobs: [] } : runs(run(5, "completed", "cancelled", { workflowId: 1 }), run(6, "completed", "success", { workflowId: 1 })) })), "safe");
  assert.equal(await standingOf((path) => ({ body: jobsReply(path) ? { total_count: 0, jobs: [] } : runs(run(5, "completed", "success"), run(6, "completed", "failure", { event: "schedule" })) })), "safe");
});

test("a list whose pages disagree, or that repeats a run in place of one it never listed, is never safe", async () => {
  const pageOne = Array.from({ length: 100 }, (_, index) => run(index + 1, "completed", "success"));
  assert.equal(
    await standingOf((path) => ({ body: jobsReply(path) ? { total_count: 0, jobs: [] } : pageOf(path) === 1 ? { total_count: 101, workflow_runs: pageOne } : { total_count: 101, workflow_runs: [pageOne[0]] } })),
    "going",
    "101 promised, one repeated",
  );
  assert.equal(await standingOf((path) => ({ body: jobsReply(path) ? { total_count: 0, jobs: [] } : { workflow_runs: [run(5, "completed", "success")] } })), "going", "no count");
});

test("a pull request with no head commit waits rather than reading as done", async () => {
  await withGitHub(
    () => ({ body: runs() }),
    (checks) =>
      Effect.gen(function* () {
        const none = { repo: "owner/name", headSha: "" };
        assert.equal(standing((yield* checks.of([none], TOKEN, 1))(none)), "going");
      }),
  );
});
