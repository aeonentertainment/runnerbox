import assert from "node:assert/strict";
import { access, chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { openSession, pairWithCode } from "@runnerbox/client-runtime";
import type { HistorySyncView } from "@runnerbox/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import { lockPath, markPath, readMark, tryAcquireSyncLock } from "runnerbox/src/tracking/sync-lock.ts";
import { TEST_APP, USER_TOKEN, writeGitHubSession } from "../testing/githubSession.ts";
import { startTestServer } from "../testing/testServer.ts";

const dir = await mkdtemp(join(tmpdir(), "rbx-sync-"));
after(() => rm(dir, { recursive: true, force: true }));
const TIMING = { pollMs: 50, slowMs: 300, maxBackoffMs: 400, idleMs: 200, checkMs: 20, historyCheckMs: 30, historyEveryMs: 3_600_000 };
const HOUR = 3_600_000;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const exists = (path: string) => access(path).then(() => true, () => false);
async function until(ready: () => boolean | Promise<boolean>, what: string, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await ready())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(20);
  }
}

// A stand-in for GitHub's Actions API: one finished run of owner/name an hour ago, run 7 of its
// workflow, with one job. `remaining` is the hourly budget every reply reports, and `jobsDelayMs`
// holds the jobs reply back.
async function fakeGitHub(script: { remaining: number; jobsDelayMs: number; onlyFor?: string }) {
  const paths: string[] = [];
  const at = new Date(Date.now() - HOUR).toISOString();
  const job = { id: 31, run_id: 3, run_attempt: 1, name: "test", conclusion: "success", created_at: at, started_at: at, completed_at: at, runner_name: "box-1", labels: ["example-linux"], head_branch: "main", head_sha: "abc", workflow_name: "ci", steps: [] };
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "", "http://x");
    paths.push(url.pathname);
    const headers = { "content-type": "application/json", "x-ratelimit-remaining": String(script.remaining), "x-ratelimit-limit": "5000", "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 3600) };
    if (url.pathname.startsWith("/user/installations")) return void response.writeHead(200, headers).end(JSON.stringify({ total_count: 0, installations: [] }));
    // A repository only one token can see, as one only the App is installed on.
    if (script.onlyFor !== undefined && request.headers.authorization !== `Bearer ${script.onlyFor}`) return void response.writeHead(404, headers).end(JSON.stringify({ message: "Not Found" }));
    if (url.pathname === "/repos/owner/name/actions/runs") return void response.writeHead(200, headers).end(JSON.stringify({ total_count: 1, workflow_runs: [{ id: 3, run_attempt: 1, run_number: 7, created_at: at, updated_at: at, conclusion: "success", repository: { private: false } }] }));
    if (url.pathname === "/repos/owner/name/actions/runs/3/jobs") return void setTimeout(() => response.writeHead(200, headers).end(JSON.stringify({ jobs: [job] })), script.jobsDelayMs);
    response.writeHead(404, headers).end("{}");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return { apiBase: `http://127.0.0.1:${port}`, paths, close: () => new Promise((resolve) => server.closeAllConnections() ?? server.close(resolve)) };
}

// A server with a report.env token and owner/name's log, last read in full two hours ago back 8
// days, by `mark`'s chooser, and a way to watch its sync.
async function setup({ remaining = 4000, jobsDelayMs = 0, by = "cli", onlyFor, signedIn = false, prepare = async () => undefined }: { remaining?: number; jobsDelayMs?: number; by?: "cli" | "app"; onlyFor?: string; signedIn?: boolean; prepare?: (stateDir: string) => Promise<void> } = {}) {
  const github = await fakeGitHub({ remaining, jobsDelayMs, ...(onlyFor === undefined ? {} : { onlyFor }) });
  const reportEnvPath = join(dir, `report-${Math.random()}.env`);
  await writeFile(reportEnvPath, "GITHUB_TOKEN=not-a-real-token\n");
  await chmod(reportEnvPath, 0o600);
  const server = await startTestServer({
    fixtures: false,
    queue: { apiBase: github.apiBase, reportEnvPath, timing: TIMING, ...(signedIn ? { loginBase: github.apiBase, app: TEST_APP } : {}) },
    prepare: async (stateDir) => {
      if (signedIn) await writeGitHubSession(stateDir);
      const log = join(stateDir, "owner__name.ndjson");
      await writeFile(log, "");
      await writeFile(markPath(log), JSON.stringify({ v: 1, since: new Date(Date.now() - 8 * 24 * HOUR).toISOString(), through: new Date(Date.now() - 2 * HOUR).toISOString(), by }));
      await prepare(stateDir);
    },
  });
  const { code } = await server.createPairingCode(["history:read"]);
  const { token } = await Effect.runPromise(pairWithCode(server.baseUrl, code, "test"));
  const views: HistorySyncView[] = [];
  const fiber = Effect.runFork(Effect.scoped(Effect.flatMap(openSession(server.baseUrl, token), ({ client }) => Stream.runForEach(client["history.subscribeSync"](), (view) => Effect.sync(() => views.push(view))))));
  const log = join(server.stateDir, "owner__name.ndjson");
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await Effect.runPromise(Fiber.interrupt(fiber));
    await server.close(false);
  };
  const done = async () => {
    await close();
    await github.close();
    await rm(server.stateDir, { recursive: true, force: true });
  };
  return { github, views, log, close, done };
}

test("serve reads a repository again once its read is an hour old, with the run's number, and says when", async () => {
  const { views, log, done } = await setup();
  try {
    await until(async () => (await readFile(log, "utf8")).includes('"jobId":31'), "the job in the log");
    assert.equal(JSON.parse((await readFile(log, "utf8")).trim()).runNumber, 7);
    await until(() => Date.now() - Date.parse(views.at(-1)?.repos[0]?.readAt ?? "0") < 60_000, "the read in the view");
    const { readAt: _readAt, writtenAt, readBackTo, ...rest } = views.at(-1)?.repos[0] ?? { readAt: null, writtenAt: null, readBackTo: null };
    assert.ok(Date.now() - Date.parse(writtenAt ?? "0") < 60_000, "the job's write shows");
    assert.deepEqual(rest, { repo: "owner/name", reading: false, added: null, complete: true, problem: null, isPrivate: false });
    assert.ok(Date.parse(readBackTo ?? "") < Date.now() - 7 * 24 * HOUR, "the new read joins the last one");
    assert.equal(views.at(-1)?.canRead, true);
  } finally {
    await done();
  }
});

test("a repository another process is reading is left to it, and shows as being read", async () => {
  let release: (() => Promise<void>) | undefined;
  const { github, views, done } = await setup({
    prepare: async (stateDir) => {
      const lock = await tryAcquireSyncLock(join(stateDir, "owner__name.ndjson"));
      release = () => lock?.release(null, "cli") ?? Promise.resolve();
    },
  });
  try {
    await until(() => views.at(-1)?.repos[0]?.reading === true, "the other process's read in the view");
    await sleep(200);
    assert.equal(github.paths.length, 0, "GitHub isn't asked while another process reads");
    await release?.();
    await until(() => github.paths.length > 0, "the read once the lock is free");
  } finally {
    await done();
  }
});

test("a read that would leave too little of the hourly limit stops, and the view says until when", async () => {
  const { github, views, log, done } = await setup({ remaining: 10 });
  try {
    await until(() => typeof views.at(-1)?.pausedUntil === "string", "the pause");
    const asked = github.paths.length;
    await sleep(200);
    assert.equal(github.paths.length, asked, "nothing more is asked until the reset");
    assert.equal(await readFile(log, "utf8"), "");
    assert.equal(views.at(-1)?.repos[0]?.problem, null);
    assert.ok(Date.now() - Date.parse(views.at(-1)?.repos[0]?.readAt ?? "0") > HOUR, "the mark still says when it was read in full");
  } finally {
    await done();
  }
});

test("a server that closes mid-read stops its requests, and lets go of the lock only once the read has settled", async () => {
  const { github, log, close, done } = await setup({ jobsDelayMs: 400 });
  try {
    await until(() => github.paths.some((path) => path.endsWith("/jobs")), "the jobs request");
    await close();
    assert.equal(await exists(lockPath(log)), false);
    const asked = github.paths.length;
    await sleep(600);
    assert.equal(github.paths.length, asked, "no request after the close");
    assert.equal(await readFile(log, "utf8"), "", "no append after the close");
  } finally {
    await done();
  }
});

test("a log deleted while it's read stays deleted", async () => {
  const { github, log, views, done } = await setup({ jobsDelayMs: 300 });
  try {
    await until(() => github.paths.some((path) => path.endsWith("/jobs")), "the jobs request");
    await rm(log);
    await until(() => views.at(-1)?.repos.length === 0 || views.at(-1)?.repos[0]?.reading === false, "the read to end");
    await sleep(100);
    assert.equal(await exists(log), false);
    assert.equal(await readMark(log), null);
  } finally {
    await done();
  }
});

test("a log the App's sync made isn't read once the App no longer reaches its repository", async () => {
  const { github, views, done } = await setup({ by: "app" });
  try {
    await until(() => views.length > 0, "a view");
    await sleep(300);
    assert.equal(github.paths.length, 0);
    assert.deepEqual(views.at(-1)?.repos, []);
  } finally {
    await done();
  }
});

test("a repository report.env's token can't see is read with the App sign-in's", async () => {
  const { github, log, views, done } = await setup({ onlyFor: USER_TOKEN, signedIn: true });
  try {
    await until(async () => (await readFile(log, "utf8")).includes('"jobId":31'), "the job in the log");
    assert.ok(github.paths.length >= 2, "the first token was tried, then the other");
    await until(() => views.at(-1)?.repos[0]?.problem === null && views.at(-1)?.repos[0]?.reading === false, "a clean read in the view");
  } finally {
    await done();
  }
});
