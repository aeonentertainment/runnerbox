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
import { checksOf, jobOfRecord, jobsOf } from "./commitChecks.ts";
import * as PullChecks from "./PullChecks.ts";

const TOKEN = "not-a-real-token";
const TIMING = { pollMs: 50, slowMs: 300, maxBackoffMs: 400, idleMs: 200, checkMs: 20 };
const job = (name: string, attempt: number, status: string, conclusion: string | null) => ({
  run_id: 5,
  run_attempt: attempt,
  workflow_name: "ci",
  name,
  status,
  conclusion,
  started_at: "2026-11-15T10:00:00Z",
  completed_at: conclusion === null ? null : "2026-11-15T10:02:00Z",
});

test("a job from history and the same job from GitHub show once, at its newest attempt", () => {
  const recorded = (name: string, conclusion: string) =>
    jobOfRecord({ v: 1, repo: "owner/name", workflow: "ci", job: name, jobId: 1, runId: 5, attempt: 1, branch: "main", headSha: "a".repeat(40), conclusion, runner: "example-1", labels: ["example-linux"], createdAt: "2026-11-15T09:59:00Z", startedAt: "2026-11-15T10:00:00Z", completedAt: "2026-11-15T10:02:00Z", steps: [] });
  const fromGitHub = jobsOf({ jobs: [job("test", 1, "completed", "success"), job("lint", 2, "in_progress", null)] });
  assert.ok(fromGitHub !== null);
  assert.deepEqual(checksOf([recorded("test", "success"), recorded("lint", "failure"), ...fromGitHub.jobs]), [
    { name: "lint", workflow: "ci", state: "running", startedAt: "2026-11-15T10:00:00Z", durationMs: null },
    { name: "test", workflow: "ci", state: "passed", startedAt: "2026-11-15T10:00:00Z", durationMs: 120_000 },
  ]);
});

test("a run that ended has its jobs fetched once, and a re-run of it still shows", async () => {
  const sha = "e".repeat(40);
  // The run's current attempt: 1 failed and ended, until the test re-runs it as 2.
  let attempt = 1;
  const asked: string[] = [];
  const server = createServer((request, response) => {
    const path = request.url ?? "";
    asked.push(path);
    const reply = path.includes(`head_sha=${sha}`)
      ? { workflow_runs: [{ id: 5, run_attempt: attempt, status: attempt === 1 ? "completed" : "in_progress" }] }
      : { jobs: [attempt === 1 ? job("test", 1, "completed", "failure") : job("test", 2, "in_progress", null)] };
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(reply));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const apiBase = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  const stateDir = await mkdtemp(join(tmpdir(), "runnerbox-checks-"));
  const layer = PullChecks.layer.pipe(Layer.provide(StateLogs.layer), Layer.provide(ServerPaths.layer(stateDir)), Layer.provide(QueueConfig.layerTest({ apiBase, reportEnvPath: "/nonexistent/report.env", timing: TIMING })));
  const commit = { repo: "owner/name", headSha: sha };
  const jobsAsked = () => asked.filter((path) => path.includes("/runs/5/attempts/")).length;
  try {
    await Effect.runPromise(
      Effect.gen(function* () {
        const checks = yield* PullChecks.PullChecks;
        const look = (at: number) => checks.of([commit], TOKEN, at).pipe(Effect.map((checksOf) => checksOf(commit).map((check) => check.state)));
        assert.deepEqual(yield* look(1), ["failed"]);
        assert.deepEqual(yield* look(2), ["failed"]);
        assert.equal(jobsAsked(), 1);
        attempt = 2;
        assert.deepEqual(yield* look(3), ["running"]);
        assert.equal(jobsAsked(), 2);
      }).pipe(Effect.provide(layer)),
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(stateDir, { recursive: true, force: true });
  }
});

// A stand-in for GitHub answering with `reply`, and PullChecks pointed at it.
type Reply = (path: string) => { status?: number; headers?: Record<string, string>; body: unknown };
type Use = (checks: typeof PullChecks.PullChecks.Service, asked: ReadonlyArray<string>) => Effect.Effect<void>;
const withGitHub = async (reply: Reply, use: Use) => withGitHubIn(await mkdtemp(join(tmpdir(), "runnerbox-checks-")), reply, use);
// The same over the state directory `stateDir`, whose job history PullChecks reads.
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

// A run's jobs as GitHub pages them, 100 to a page, with `failing` the one that failed.
const pagedJobs = (path: string, total: number, failing: number) => {
  const page = Number(new URL(path, "http://x").searchParams.get("page") ?? "1");
  const jobs = Array.from({ length: Math.max(0, Math.min(100, total - (page - 1) * 100)) }, (_, index) => {
    const at = (page - 1) * 100 + index;
    return job(`job ${at}`, 1, "completed", at === failing ? "failure" : "success");
  });
  return { total_count: total, jobs };
};

test("a run with more than a page of jobs shows the failure on a later page", async () => {
  const commit = { repo: "owner/name", headSha: "f".repeat(40) };
  await withGitHub(
    (path) => ({ body: path.includes("head_sha=") ? { workflow_runs: [{ id: 5, run_attempt: 1, status: "completed" }] } : pagedJobs(path, 150, 120) }),
    (checks) =>
      Effect.gen(function* () {
        const states = (yield* checks.of([commit], TOKEN, 1))(commit).map((check) => check.state);
        assert.equal(states.length, 150);
        assert.equal(states.filter((state) => state === "failed").length, 1);
      }),
  );
});

test("an ended run with more jobs than are read says the rest are unread, and isn't read again", async () => {
  const commit = { repo: "owner/name", headSha: "f".repeat(40) };
  await withGitHub(
    (path) => ({ body: path.includes("head_sha=") ? { workflow_runs: [{ id: 5, run_attempt: 1, status: "completed" }] } : pagedJobs(path, 5_000, -1) }),
    (checks, asked) =>
      Effect.gen(function* () {
        const unread = (yield* checks.of([commit], TOKEN, 1))(commit).filter((check) => check.state !== "passed");
        assert.equal(unread.length, 1);
        assert.equal(unread[0]?.state, "waiting");
        assert.match(unread[0]?.name ?? "", /\d+ more jobs/);
        const before = asked.filter((path) => path.includes("/jobs")).length;
        yield* checks.of([commit], TOKEN, 2);
        assert.equal(asked.filter((path) => path.includes("/jobs")).length, before);
      }),
  );
});

test("a repository GitHub refuses leaves the others' checks shown, and a spent budget stops the asking", async () => {
  const refused = { repo: "owner/refused", headSha: "a".repeat(40) };
  const fine = { repo: "owner/name", headSha: "b".repeat(40) };
  const answer = (path: string) => ({ body: path.includes("head_sha=") ? { workflow_runs: [{ id: 5, run_attempt: 1, status: "completed" }] } : { total_count: 1, jobs: [job("test", 1, "completed", "failure")] } });
  await withGitHub(
    (path) => (path.includes("owner/refused") ? { status: 403, body: { message: "Resource not accessible by integration" } } : answer(path)),
    (checks) =>
      Effect.gen(function* () {
        const checksOf = yield* checks.of([refused, fine], TOKEN, 1);
        assert.deepEqual(checksOf(refused).map((check) => check.state), ["waiting"], "what GitHub didn't give is still waiting");
        assert.deepEqual(checksOf(fine).map((check) => check.state), ["failed"]);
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
});

const states = (checks: ReadonlyArray<{ readonly state: string }>) => checks.map((check) => check.state).toSorted();
const ended = { workflow_runs: [{ id: 5, run_attempt: 1, status: "completed" }] };

test("a page GitHub fails keeps the failure read before it, and the rest waits", async () => {
  const commit = { repo: "owner/name", headSha: "f".repeat(40) };
  await withGitHub(
    (path) => (path.includes("head_sha=") ? { body: ended } : path.includes("page=2") ? { status: 500, body: {} } : { body: pagedJobs(path, 150, 3) }),
    (checks) =>
      Effect.gen(function* () {
        const shown = states((yield* checks.of([commit], TOKEN, 1))(commit));
        assert.ok(shown.includes("failed"));
        assert.ok(shown.includes("waiting"));
      }),
  );
});

test("a re-run whose jobs GitHub doesn't give never shows the first attempt's green as the answer", async () => {
  const commit = { repo: "owner/name", headSha: "f".repeat(40) };
  let attempt = 1;
  await withGitHub(
    (path) =>
      path.includes("head_sha=")
        ? { body: { workflow_runs: [{ id: 5, run_attempt: attempt, status: "completed" }] } }
        : path.includes("/attempts/2/")
          ? { status: 500, body: {} }
          : { body: { total_count: 1, jobs: [job("test", 1, "completed", "success")] } },
    (checks) =>
      Effect.gen(function* () {
        assert.deepEqual(states((yield* checks.of([commit], TOKEN, 1))(commit)), ["passed"]);
        attempt = 2;
        assert.ok(states((yield* checks.of([commit], TOKEN, 2))(commit)).includes("waiting"));
      }),
  );
});

test("a full page with no count goes on to the next one", async () => {
  const commit = { repo: "owner/name", headSha: "f".repeat(40) };
  await withGitHub(
    (path) => ({ body: path.includes("head_sha=") ? ended : { jobs: pagedJobs(path, 120, 110).jobs } }),
    (checks) =>
      Effect.gen(function* () {
        const shown = states((yield* checks.of([commit], TOKEN, 1))(commit));
        assert.equal(shown.length, 120);
        assert.ok(shown.includes("failed"));
      }),
  );
});

test("a wait GitHub asks for holds every look until it's over, and those looks never read as done", async () => {
  const commit = { repo: "owner/name", headSha: "f".repeat(40) };
  await withGitHub(
    (path) => (path.includes("head_sha=") ? { status: 429, headers: { "retry-after": "120" }, body: {} } : { body: { total_count: 0, jobs: [] } }),
    (checks, asked) =>
      Effect.gen(function* () {
        yield* checks.of([commit], TOKEN, 1);
        const before = asked.length;
        assert.deepEqual(states((yield* checks.of([commit], TOKEN, 2))(commit)), ["waiting"]);
        assert.equal(asked.length, before);
      }),
  );
});

test("a run history holds only part of is asked of GitHub, and history without a count proves nothing", async () => {
  const sha = "c".repeat(40);
  const commit = { repo: "owner/name", headSha: sha };
  for (const runJobs of [150, undefined, 1]) {
    const stateDir = await mkdtemp(join(tmpdir(), "runnerbox-checks-history-"));
    const record = { v: 1, repo: "owner/name", workflow: "ci", job: "lint", jobId: 1, runId: 5, attempt: 1, branch: "main", headSha: sha, ...(runJobs === undefined ? {} : { runJobs }), conclusion: "success", runner: "example-1", labels: ["example-linux"], createdAt: new Date().toISOString(), startedAt: new Date().toISOString(), completedAt: new Date().toISOString(), steps: [] };
    await writeFile(join(stateDir, "owner__name.ndjson"), `${JSON.stringify(record)}\n`);
    await withGitHubIn(
      stateDir,
      (path) => ({ body: path.includes("head_sha=") ? ended : { total_count: 2, jobs: [job("lint", 1, "completed", "success"), job("test", 1, "completed", "failure")] } }),
      (checks, asked) =>
        Effect.gen(function* () {
          const shown = states((yield* checks.of([commit], TOKEN, 1))(commit));
          // History that holds the whole run answers it, and GitHub isn't asked for its jobs.
          if (runJobs === 1) assert.deepEqual([shown, asked.filter((path) => path.includes("/jobs")).length], [["passed"], 0]);
          else assert.ok(shown.includes("failed"), `runJobs ${runJobs}`);
        }),
    );
  }
});
