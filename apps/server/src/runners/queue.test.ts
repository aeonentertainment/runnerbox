import assert from "node:assert/strict";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { openSession, pairWithCode } from "@runnerbox/client-runtime";
import type { QueueView } from "@runnerbox/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import { TEST_APP, USER_TOKEN, writeGitHubSession } from "../testing/githubSession.ts";
import { startTestServer } from "../testing/testServer.ts";
import { createGitHubReader } from "../github/githubReader.ts";
import type { JobRecord } from "runnerbox/src/tracking/job-record.ts";
import { afterPoll, reposToPoll, runIds, runningJobs, usualTimes, waitingJobs } from "./queueRules.ts";

const dir = await mkdtemp(join(tmpdir(), "runnerbox-queue-"));
after(() => rm(dir, { recursive: true, force: true }));
const TOKEN = "not-a-real-token";
const TIMING = { pollMs: 50, slowMs: 300, maxBackoffMs: 400, idleMs: 200, checkMs: 20 };
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
// Waits for `ready`, so a loaded machine running every test at once doesn't fail on timing.
async function until(ready: () => boolean, what: string, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (!ready()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(20);
  }
}

// A stand-in for GitHub's API: one queued run in owner/name holding a job for the fixtures'
// example-linux label, a job for another label, and one already running. Each reply has an ETag,
// a request repeating it gets a 304, and `script` sets the budget headers or a refusal.
// `quietFor(ms)` says no request has been open or arrived for longer than `ms`.
async function fakeGitHub() {
  const requests: { path: string; etag: string | undefined; auth: string | undefined }[] = [];
  let open = 0;
  let lastAt = Date.now();
  const quietFor = (ms: number) => open === 0 && Date.now() - lastAt > ms;
  const script = { remaining: 4000, limit: 5000, refuse: null as null | { status: number; retryAfter?: number; body?: string }, forbid: null as string | null, releasesDown: false };
  const jobs = {
    jobs: [
      { name: "test", workflow_name: "ci", status: "queued", labels: ["self-hosted", "example-linux"], created_at: "2026-11-15T12:00:00Z", html_url: "https://github.com/owner/name/actions/runs/1/job/11" },
      { name: "lint", workflow_name: "ci", status: "queued", labels: ["ubuntu-24.04"], created_at: "2026-11-15T12:00:00Z", html_url: "https://github.com/owner/name/actions/runs/1/job/12" },
      { name: "build", workflow_name: "ci", status: "in_progress", labels: ["self-hosted", "example-linux"], created_at: "2026-11-15T11:59:00Z", html_url: "https://github.com/owner/name/actions/runs/1/job/13" },
    ],
  };
  const releases: Record<string, unknown> = {
    "/repos/cli/cli/releases/latest": { tag_name: "v2.83.0", published_at: "2026-11-01T00:00:00Z" },
    "/repos/cli/cli/releases/tags/v2.45.0": { tag_name: "v2.45.0", published_at: "2024-02-07T00:00:00Z" },
    "/repos/actions/runner/releases/latest": { tag_name: "v2.338.2", published_at: "2026-10-20T00:00:00Z" },
    "/repos/actions/runner/releases/tags/v2.338.2": { tag_name: "v2.338.2", published_at: "2026-10-20T00:00:00Z" },
  };
  const body = (path: string) =>
    releases[path] ??
    // A signed-in server lists the App's installations; this one has none.
    (path.startsWith("/user/installations") ? { total_count: 0, installations: [] } : null) ??
    (path.startsWith("/repos/owner/name/actions/runs?status=queued")
      ? { workflow_runs: [{ id: 1, created_at: "2026-11-15T12:00:00Z" }] }
      : path.startsWith("/repos/owner/name/actions/runs/1/jobs")
        ? jobs
        : path.includes("/actions/runs?")
          ? { workflow_runs: [] }
          : null);
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const path = request.url ?? "";
    const etag = request.headers["if-none-match"];
    open += 1;
    lastAt = Date.now();
    response.once("close", () => {
      open -= 1;
      lastAt = Date.now();
    });
    requests.push({ path, etag: typeof etag === "string" ? etag : undefined, auth: request.headers.authorization });
    const rate = { "x-ratelimit-remaining": String(script.remaining), "x-ratelimit-limit": String(script.limit), "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 3600) };
    if (script.refuse) {
      response.writeHead(script.refuse.status, { ...rate, ...(script.refuse.retryAfter ? { "retry-after": String(script.refuse.retryAfter) } : {}) }).end(script.refuse.body ?? "{}");
      return;
    }
    if (script.releasesDown && path.includes("/releases/")) return void response.writeHead(502, rate).end("{}");
    if (script.forbid && path.startsWith(`/repos/${script.forbid}/`)) return void response.writeHead(403, rate).end(JSON.stringify({ message: "Resource protected by organization SAML enforcement." }));
    const reply = body(path);
    if (!reply) return void response.writeHead(404, rate).end("{}");
    const tag = `"${path}"`;
    if (etag === tag) return void response.writeHead(304, { ...rate, etag: tag }).end();
    response.writeHead(200, { ...rate, etag: tag, "content-type": "application/json" }).end(JSON.stringify(reply));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return { apiBase: `http://127.0.0.1:${port}`, requests, script, quietFor, close: () => new Promise((resolve) => server.close(resolve)) };
}

async function reportEnv(name: string, mode = 0o600) {
  const path = join(dir, name);
  await writeFile(path, `GITHUB_TOKEN=${TOKEN}\n`);
  await chmod(path, mode);
  return path;
}

// A server whose queue poll talks to the stand-in, and a way to watch its queue. `signedIn` gives it
// no report.env and signs it in to GitHub through the App instead.
async function setup(envMode = 0o600, { signedIn = false } = {}) {
  const github = await fakeGitHub();
  const reportEnvPath = signedIn ? join(dir, "missing.env") : await reportEnv(`report-${Math.random()}.env`, envMode);
  const server = await startTestServer({
    queue: { apiBase: github.apiBase, reportEnvPath, timing: TIMING, ...(signedIn ? { loginBase: github.apiBase, app: TEST_APP } : {}) },
    ...(signedIn ? { prepare: (stateDir: string) => writeGitHubSession(stateDir) } : {}),
  });
  const { code } = await server.createPairingCode(["history:read", "runners:read"]);
  const { token } = await Effect.runPromise(pairWithCode(server.baseUrl, code, "test"));
  const views: QueueView[] = [];
  const watch = () =>
    Effect.runFork(
      Effect.scoped(Effect.flatMap(openSession(server.baseUrl, token), ({ client }) => Stream.runForEach(client["runners.subscribeQueue"](), (view) => Effect.sync(() => views.push(view))))),
    );
  const state = () => Effect.runPromise(Effect.scoped(Effect.flatMap(openSession(server.baseUrl, token), ({ client }) => client["runners.state"]())));
  return {
    github,
    views,
    watch,
    state,
    stop: (fiber: Fiber.Fiber<unknown, unknown>) => Effect.runPromise(Fiber.interrupt(fiber)),
    close: async () => {
      await server.close();
      await github.close();
    },
  };
}

test("GitHub is never asked while no one watches, and stops being asked a minute after the last one leaves", async () => {
  const { github, views, watch, stop, close } = await setup();
  try {
    await sleep(300);
    assert.equal(github.requests.length, 0, "no watcher, no requests");
    const fiber = watch();
    await until(() => views.at(-1)?.status === "watching", "the first poll");
    const last = views.at(-1);
    assert.deepEqual(last?.waiting.map(({ repo, workflow, job, label }) => [repo, workflow, job, label]), [["owner/name", "ci", "test", "example-linux"]]);
    assert.ok(github.requests.every((request) => request.auth === `Bearer ${TOKEN}`));
    assert.ok(
      github.requests.every((request) => /^\/repos\/owner\/(name|other)\/actions\/runs/.test(request.path) || /^\/repos\/(cli\/cli|actions\/runner)\/releases\//.test(request.path)),
      "only the synced repos' Actions runs, and the fixed tools' releases",
    );
    await stop(fiber);
    // A look that began inside the idle window may still be asking when it ends, so this waits for
    // a silence longer than the poll ever leaves between looks, which a poll still going never gives.
    await until(() => github.quietFor(TIMING.maxBackoffMs), "nothing after the idle minute");
  } finally {
    await close();
  }
});

test("a reply that hasn't changed is a 304 and changes nothing", async () => {
  const { github, views, watch, stop, close } = await setup();
  try {
    const fiber = watch();
    await until(() => github.requests.some((request) => request.etag !== undefined), "a repeated request");
    await stop(fiber);
    const repeated = github.requests.filter((request) => request.etag !== undefined);
    assert.ok(repeated.length > 0, "later polls send the ETag back");
    assert.ok(repeated.every((request) => request.etag === `"${request.path}"`));
    const watching = views.filter((view) => view.status === "watching");
    assert.ok(watching.length >= 1);
    assert.ok(watching.every((view) => view.waiting.length === 1 && view.waiting[0]?.job === "test"));
  } finally {
    await close();
  }
});

test("a short budget slows the poll, a nearly spent one stops it, and Retry-After is honoured", async () => {
  const { github, views, watch, stop, close } = await setup();
  try {
    github.script.remaining = 1000; // 20% left
    const fiber = watch();
    await until(() => views.at(-1)?.status === "slowed", "the slow pace");
    github.script.remaining = 100; // 2% left
    await until(() => views.at(-1)?.status === "paused", "the stop");
    assert.ok(views.at(-1)?.resumesAt, "it says when it starts again");
    const pausedAt = github.requests.length;
    await sleep(300);
    assert.equal(github.requests.length, pausedAt, "nothing while paused until the reset");
    await stop(fiber);
  } finally {
    await close();
  }

  const limited = await setup();
  try {
    limited.github.script.refuse = { status: 429, retryAfter: 1 };
    const fiber = limited.watch();
    await until(() => limited.views.at(-1)?.status === "paused", "the pause for Retry-After");
    const afterLimit = limited.github.requests.length;
    await sleep(600);
    assert.equal(limited.github.requests.length, afterLimit, "no request before Retry-After runs out");
    await limited.stop(fiber);
  } finally {
    await limited.close();
  }
});

test("without a report.env, the queue reads GitHub with the server's App sign-in", async () => {
  const { github, views, watch, stop, close } = await setup(0o600, { signedIn: true });
  try {
    const fiber = watch();
    await until(() => views.at(-1)?.status === "watching", "the first poll");
    assert.deepEqual(views.at(-1)?.waiting.map(({ job }) => job), ["test"]);
    const runs = github.requests.filter((request) => request.path.includes("/actions/runs"));
    assert.ok(runs.length > 0 && runs.every((request) => request.auth === `Bearer ${USER_TOKEN}`));
    await stop(fiber);
  } finally {
    await close();
  }
});

test("a report.env others can read is refused, and nothing is sent", async () => {
  const { github, views, watch, stop, close } = await setup(0o644);
  try {
    const fiber = watch();
    await until(() => views.length > 0, "the first view");
    await sleep(300);
    await stop(fiber);
    assert.equal(github.requests.length, 0);
    assert.ok(views.every((view) => view.status === "off"));
  } finally {
    await close();
  }
});

test("a repo name that fails the pattern is never polled, and the rest are capped, the most active first", () => {
  const activity = [
    { repo: "owner/../evil", lastAt: 9 },
    { repo: "owner/..", lastAt: 9 },
    { repo: "https://example.com/x", lastAt: 9 },
    ...Array.from({ length: 12 }, (_, index) => ({ repo: `owner/repo${index}`, lastAt: index })),
  ];
  const { repos, leftOut } = reposToPoll(activity);
  assert.equal(repos.length, 10);
  assert.equal(repos[0], "owner/repo11");
  assert.equal(leftOut, 2);
  assert.ok(repos.every((repo) => /^owner\/repo\d+$/.test(repo)));
});

test("errors back off, doubling up to the cap, and a good reply resets the pace", () => {
  const timing = { pollMs: 20_000, slowMs: 120_000, maxBackoffMs: 300_000 };
  const error = { kind: "error", message: "GitHub answered 502" } as const;
  const delays: number[] = [];
  let failures = 0;
  for (let i = 0; i < 6; i += 1) {
    const next = afterPoll(error, failures, timing, 0);
    delays.push(next.delayMs);
    failures = next.failures;
  }
  assert.deepEqual(delays, [40_000, 80_000, 160_000, 300_000, 300_000, 300_000]);
  assert.equal(afterPoll({ kind: "ok", budget: null }, failures, timing, 0).delayMs, 20_000);
});

test("a repo that refuses the token is skipped and the others still polled, but a secondary limit stops it all", async () => {
  const { github, views, watch, stop, close } = await setup();
  try {
    github.script.forbid = "owner/other";
    const fiber = watch();
    await until(() => views.at(-1)?.status === "watching" && views.at(-1)?.waiting.length === 1, "owner/name's job despite owner/other's 403");
    await stop(fiber);
  } finally {
    await close();
  }

  const secondary = await setup();
  try {
    secondary.github.script.refuse = { status: 403, body: JSON.stringify({ message: "You have exceeded a secondary rate limit." }) };
    const fiber = secondary.watch();
    await until(() => secondary.views.at(-1)?.status === "paused", "a pause for the secondary limit");
    const resumesAt = Date.parse(secondary.views.at(-1)?.resumesAt ?? "");
    assert.ok(resumesAt - Date.now() > 50_000, "at least the minute GitHub asks for");
    await secondary.stop(fiber);
  } finally {
    await secondary.close();
  }
});

test("queued runs come first, the longest waiting first, and the queued runs that don't fit are counted", () => {
  const run = (id: number, minute: number) => ({ id, created_at: `2026-11-15T12:${String(minute).padStart(2, "0")}:00Z` });
  const queued = { workflow_runs: Array.from({ length: 12 }, (_, index) => run(100 + index, 50 - index)) };
  const inProgress = { workflow_runs: [run(1, 59)] };
  const { ids, leftOut } = runIds("owner/name", queued, inProgress);
  assert.equal(ids.length, 10);
  assert.equal(ids[0], 111, "the oldest queued run first");
  assert.ok(!ids.includes(1), "in-progress runs only fill what's left");
  assert.equal(leftOut, 2);
});

test("a job this machine's runner is running carries its pull request or branch, and its usual time from runs that passed", () => {
  const ran = (minutes: number, conclusion: string): JobRecord => ({
    v: 1, repo: "owner/name", workflow: "ci", job: "test", jobId: minutes, runId: minutes, attempt: 1, branch: "main", conclusion, runner: "example-linux-1", labels: ["example-linux"],
    createdAt: "2026-11-15T10:00:00Z", startedAt: "2026-11-15T10:00:00Z", completedAt: new Date(Date.parse("2026-11-15T10:00:00Z") + minutes * 60_000).toISOString(), steps: [],
  });
  const usual = usualTimes([ran(4, "success"), ran(6, "success"), ran(8, "success"), ran(1, "failure")]);
  const run = (id: number, branch: string, from: string, pulls: { number: number }[]) => ({ id, created_at: "2026-11-15T12:00:00Z", head_branch: branch, head_repository: { full_name: from }, pull_requests: pulls });
  const { refs } = runIds("owner/name", { workflow_runs: [run(7, "fix", "owner/name", [{ number: 482 }])] }, { workflow_runs: [run(8, "main", "owner/name", []), run(9, "main", "someone/name", []), run(10, "b".repeat(300), "owner/name", [])] });
  assert.deepEqual([refs.get(7), refs.get(8), refs.get(9), refs.get(10)?.length], ["#482", "main", "someone:main", 100], "a fork's branch never reads as the repo's own");
  const job = (name: string, runner: string | null, url: string) => ({ name, workflow_name: "ci", status: "in_progress", labels: ["example-linux"], created_at: "2026-11-15T12:00:00Z", started_at: "2026-11-15T12:01:00Z", runner_name: runner, html_url: url });
  const body = { jobs: [job("test", "example-linux-1", "https://example.com/phish"), job("build", "someone-else-1", ""), job("lint", null, "")] };
  const running = runningJobs("owner/name", body, new Set(["example-linux-1"]), "#482", usual);
  assert.deepEqual(running.map(({ runner, job, ref, since, url, usualMs }) => [runner, job, ref, since, url, usualMs]), [["example-linux-1", "test", "#482", "2026-11-15T12:01:00Z", null, 6 * 60_000]]);
});

test("a running job carries its steps with their usual times, and where every job of its run stands", () => {
  const passed = (seconds: number): JobRecord => ({
    v: 1, repo: "owner/name", workflow: "ci", job: "test", jobId: seconds, runId: seconds, attempt: 1, branch: "main", conclusion: "success", runner: "example-linux-1", labels: ["example-linux"],
    createdAt: "2026-11-15T10:00:00Z", startedAt: "2026-11-15T10:00:00Z", completedAt: "2026-11-15T10:05:00Z",
    steps: [{ name: "Checkout", conclusion: "success", ms: 2000 }, { name: "Test", conclusion: "success", ms: seconds * 1000 }],
  });
  const job = (id: number, name: string, status: string, conclusion: string | null, steps: unknown[]) => ({ id, name, workflow_name: "ci", status, conclusion, labels: ["example-linux"], created_at: "2026-11-15T12:00:00Z", started_at: "2026-11-15T12:01:00Z", runner_name: name === "test" ? "example-linux-1" : null, steps });
  const body = {
    jobs: [
      job(1, "build", "completed", "success", []),
      job(2, "test", "in_progress", null, [
        { name: "Checkout", status: "completed", conclusion: "success", number: 1, started_at: "2026-11-15T12:01:00Z", completed_at: "2026-11-15T12:01:02Z" },
        { name: "Test", status: "in_progress", conclusion: null, number: 2, started_at: "2026-11-15T12:01:02Z", completed_at: null },
        { name: "s".repeat(300), status: "queued", conclusion: null, number: 3 },
      ]),
      job(3, "old", "completed", "cancelled", []),
      job(4, "release", "queued", null, []),
    ],
  };
  const [running] = runningJobs("owner/name", body, new Set(["example-linux-1"]), null, usualTimes([passed(100), passed(200), passed(300)]));
  assert.equal(running?.jobId, 2);
  assert.deepEqual(running?.steps?.map(({ name, state, startedAt, completedAt, usualMs }) => [name.length, state, startedAt, completedAt, usualMs]), [
    [8, "passed", "2026-11-15T12:01:00Z", "2026-11-15T12:01:02Z", 2000],
    [4, "running", "2026-11-15T12:01:02Z", null, 200_000],
    [100, "waiting", null, null, null],
  ]);
  assert.deepEqual(running?.run, [{ jobId: 1, job: "build", state: "passed" }, { jobId: 2, job: "test", state: "running" }, { jobId: 3, job: "old", state: "other" }, { jobId: 4, job: "release", state: "waiting" }]);
});

test("a job's names are cut short and its link kept only for a github.com page", () => {
  const body = {
    jobs: [
      { name: "x".repeat(300), workflow_name: "w".repeat(300), status: "queued", labels: ["example-linux"], created_at: "2026-11-15T12:00:00Z", html_url: "https://example.com/phish" },
    ],
  };
  const [job] = waitingJobs("owner/name", body, new Set(["example-linux"]));
  assert.equal(job?.job.length, 100);
  assert.equal(job?.workflow?.length, 100);
  assert.equal(job?.url, null);
});

test("the ETag cache keeps only what the last look asked for", async () => {
  const github = await fakeGitHub();
  try {
    const reader = createGitHubReader(github.apiBase);
    const a = "repos/owner/name/actions/runs?status=queued&per_page=20";
    const b = "repos/owner/name/actions/runs/1/jobs?filter=latest&per_page=100";
    await reader.get(a, TOKEN);
    reader.prune();
    await reader.get(b, TOKEN);
    reader.prune();
    await reader.get(a, TOKEN);
    assert.equal(github.requests.at(-1)?.etag, undefined, "a path the last look didn't ask for was dropped");
    await reader.get(b, TOKEN);
    assert.equal(github.requests.at(-1)?.etag, `"/${b}"`, "one it did ask for was kept");
  } finally {
    await github.close();
  }
});

test("the fixed tools' release dates are looked up once a day on a good look, and reach the runner state", async () => {
  const { github, views, watch, stop, state, close } = await setup();
  try {
    const fiber = watch();
    await until(() => views.filter((view) => view.status === "watching").length >= 3, "a few looks");
    await stop(fiber);
    const releasePaths = github.requests.filter((request) => request.path.includes("/releases/")).map((request) => request.path);
    assert.deepEqual(releasePaths.toSorted(), [
      "/repos/actions/runner/releases/latest",
      "/repos/actions/runner/releases/tags/v2.338.2",
      "/repos/cli/cli/releases/latest",
      "/repos/cli/cli/releases/tags/v2.45.0",
    ], "once each, for gh and the runner only, however many looks");
    const gh = (await state()).flatMap((install) => install.kinds.flatMap((kind) => kind.tools ?? [])).find((tool) => tool.name === "gh");
    assert.deepEqual([gh?.releasedAt, gh?.newest?.version], ["2024-02-07T00:00:00Z", "2.83.0"]);
  } finally {
    await close();
  }
});

test("a release lookup GitHub couldn't answer is asked again on the next look, not a day later", async () => {
  const { github, views, watch, stop, state, close } = await setup();
  try {
    github.script.releasesDown = true;
    const fiber = watch();
    await until(() => github.requests.some((request) => request.path.includes("/releases/")), "a failed release lookup");
    github.script.releasesDown = false;
    const newest = async () =>
      (await state()).flatMap((install) => install.kinds.flatMap((kind) => kind.tools ?? [])).find((tool) => tool.name === "gh")?.newest?.version;
    const deadline = Date.now() + 5000;
    while ((await newest()) !== "2.83.0" && Date.now() < deadline) await sleep(50);
    assert.equal(await newest(), "2.83.0");
    assert.ok(views.length > 0);
    await stop(fiber);
  } finally {
    await close();
  }
});
