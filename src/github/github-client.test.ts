import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { createGitHubClient } from "./github-client.ts";
import { RateLimitStop } from "./rate-limit-stop.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

test("stops before using up the requests other tools need, without exposing the token", async () => {
  let sent = 0;
  globalThis.fetch = async () => {
    sent++;
    return new Response(JSON.stringify({ jobs: [] }), {
      headers: { "x-ratelimit-limit": "5000", "x-ratelimit-remaining": "999", "x-ratelimit-reset": "1800000000" },
    });
  };

  const client = createGitHubClient("secret-token");
  assert.deepEqual(await client.jobs("owner/name", 1), [], "the answer that reaches the floor is kept");
  await assert.rejects(client.jobs("owner/name", 2), (error: Error) => {
    assert.ok(error instanceof RateLimitStop);
    assert.match(error.message, /Stopped with 999 GitHub requests left/);
    assert.doesNotMatch(error.message, /secret-token/);
    return true;
  });
  assert.equal(sent, 1);
});

test("without a token, requests carry no Authorization header", async () => {
  let headers: Headers | undefined;
  globalThis.fetch = async (_input, init) => {
    headers = new Headers(init?.headers);
    return new Response(JSON.stringify({ jobs: [] }));
  };

  await createGitHubClient(null).jobs("owner/name", 1);
  assert.equal(headers?.has("authorization"), false);
});

// A stand-in for GitHub's run list over `all`, newest first, filtered by `created` and paged by
// offset, as GitHub's is. `onList` runs after each answer, to change the list between pages.
function runList(all: { id: number; created_at: string; updated_at: string }[], onList: (asked: number) => void = () => {}) {
  const asked: string[] = [];
  globalThis.fetch = async (input) => {
    const params = new URL(String(input)).searchParams;
    const created = params.get("created")!;
    asked.push(created);
    const [from, to] = created.split("..").map((time) => Date.parse(time));
    const matching = all.filter((run) => Date.parse(run.created_at) >= from! && Date.parse(run.created_at) <= to! + 999).toSorted((a, b) => b.created_at.localeCompare(a.created_at) || b.id - a.id);
    const page = Number(params.get("page") ?? 1);
    const runs = matching.slice((page - 1) * 100, page * 100).map((run) => ({ ...run, run_attempt: 1, conclusion: "success" }));
    onList(asked.length);
    return new Response(JSON.stringify({ total_count: matching.length, workflow_runs: runs }));
  };
  return asked;
}

async function listAll(since: number, until: number) {
  const seen: number[] = [];
  let total = 0;
  for await (const listed of createGitHubClient("t").runs("owner/name", new Date(since), new Date(until))) {
    seen.push(...listed.runs.map((run) => run.id));
    total = listed.total;
  }
  return { seen, total };
}

const START = Date.UTC(2026, 0, 2);
const at = (ms: number) => new Date(ms).toISOString();

test("runs are listed by creation time, so one that reopens between pages hides no other", async () => {
  let all = Array.from({ length: 250 }, (_, index) => ({ id: 250 - index, created_at: at(START + (250 - index) * 60_000), updated_at: at(START + (250 - index) * 60_000) }));
  // Once the first page is read, a run on it reopens and leaves the list, which would shift an
  // offset-paged list past a run.
  runList(all, (asked) => {
    if (asked === 1) all.splice(all.findIndex((run) => run.id === 200), 1);
  });
  const { seen, total } = await listAll(START, START + 300 * 60_000);
  assert.deepEqual(seen, Array.from({ length: 250 }, (_, index) => 250 - index));
  assert.equal(total, 250);
});

test("more than a page of runs created in one second are all listed", async () => {
  const second = at(START + 60_000);
  runList(Array.from({ length: 101 }, (_, index) => ({ id: index + 1, created_at: second, updated_at: second })));
  const { seen } = await listAll(START, START + 120_000);
  assert.equal(new Set(seen).size, 101);
});

test("a run created in the day before the window is listed only if it was updated since the window began", async () => {
  runList([
    { id: 3, created_at: at(START + 60_000), updated_at: at(START + 60_000) },
    { id: 2, created_at: at(START - 10_000), updated_at: at(START + 30_000) },
    { id: 1, created_at: at(START - 20_000), updated_at: at(START - 15_000) },
  ]);
  const { seen, total } = await listAll(START, START + 120_000);
  assert.deepEqual(seen, [3, 2]);
  assert.equal(total, 2);
});

test("a refusal whose headers say it's a limit stops every other request at once, however slow its body", async () => {
  let sent = 0;
  globalThis.fetch = async () => {
    sent++;
    const slow = sent === 1;
    const body = new ReadableStream({
      async start(controller) {
        if (slow) await new Promise((resolve) => setTimeout(resolve, 600));
        controller.enqueue(new TextEncoder().encode(JSON.stringify({ message: slow ? "slow down" : "Resource not accessible" })));
        controller.close();
      },
    });
    return new Response(body, { status: 403, headers: slow ? { "retry-after": "60" } : {} });
  };
  const client = createGitHubClient("t");
  const started = Date.now();
  const results = await Promise.allSettled([1, 2, 3].map((run) => client.jobs("owner/name", run)));
  assert.deepEqual(results.map((result) => result.status === "rejected" && result.reason instanceof RateLimitStop), [true, true, true]);
  assert.equal(sent, 1);
  assert.ok(Date.now() - started < 500, "decided without waiting for the body");
});

test("while a 403's body is read to tell a limit from a permission, no other request starts", async () => {
  let sent = 0;
  globalThis.fetch = async () => {
    sent++;
    const body = new ReadableStream({
      async start(controller) {
        await new Promise((resolve) => setTimeout(resolve, 300));
        controller.enqueue(new TextEncoder().encode(JSON.stringify({ message: "You have exceeded a secondary rate limit." })));
        controller.close();
      },
    });
    return new Response(body, { status: 403 });
  };
  const client = createGitHubClient("t");
  const results = await Promise.allSettled([client.jobs("owner/name", 1), client.jobs("owner/name", 2)]);
  assert.deepEqual(results.map((result) => result.status === "rejected" && result.reason instanceof RateLimitStop), [true, true]);
  assert.equal(sent, 1);
});

test("once GitHub asks to wait, no other request is sent, and a bare 429 counts as asking", async () => {
  for (const refusal of [{ status: 403, headers: { "retry-after": "60" } }, { status: 429, headers: {} }]) {
    let sent = 0;
    globalThis.fetch = async () => {
      sent++;
      return new Response(JSON.stringify({ message: "slow down" }), refusal);
    };
    const client = createGitHubClient("t");
    await assert.rejects(client.jobs("owner/name", 1), RateLimitStop);
    await assert.rejects(client.jobs("owner/name", 2), RateLimitStop);
    assert.equal(sent, 1, `after a ${refusal.status}`);
  }
});

test("a token with a small hourly limit can still sync", async () => {
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ jobs: [] }), {
      headers: { "x-ratelimit-limit": "1000", "x-ratelimit-remaining": "900" },
    });

  assert.deepEqual(await createGitHubClient("t").jobs("owner/name", 1), []);
});

test("reads every page of a run's jobs", async () => {
  const job = (id: number) => ({
    id,
    run_id: 1,
    run_attempt: 1,
    name: "test",
    conclusion: "success",
    created_at: "2026-01-01T00:00:00Z",
    started_at: "2026-01-01T00:00:00Z",
    completed_at: "2026-01-01T00:00:01Z",
    runner_name: "box",
    labels: [],
    head_branch: null,
    workflow_name: null,
  });
  globalThis.fetch = async (input) => {
    const page = new URL(String(input)).searchParams.get("page");
    const jobs = page === "1" ? Array.from({ length: 100 }, (_, i) => job(i)) : [job(100)];
    return new Response(JSON.stringify({ jobs }));
  };

  assert.equal((await createGitHubClient("t").jobs("owner/name", 1)).length, 101);
});
