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

test("runs are listed by creation time from the window's first midnight, so one that reopens between pages hides no other", async () => {
  // 250 runs a minute apart, the newest first. Once the first page is read, one of them reopens
  // and leaves the list, which would shift an offset-paged list past a run.
  const start = Date.UTC(2026, 0, 1);
  let all = Array.from({ length: 250 }, (_, index) => ({ id: 250 - index, run_attempt: 1, created_at: new Date(start + (250 - index) * 60_000).toISOString(), conclusion: "success" }));
  const asked: string[] = [];
  globalThis.fetch = async (input) => {
    const created = new URL(String(input)).searchParams.get("created")!;
    asked.push(created);
    const [from, to] = created.split("..").map((time) => Date.parse(time));
    const matching = all.filter((run) => Date.parse(run.created_at) >= from! && Date.parse(run.created_at) <= to!);
    const page = matching.slice(0, 100);
    if (asked.length === 1) all = all.filter((run) => run.id !== 200);
    return new Response(JSON.stringify({ total_count: matching.length, workflow_runs: page }));
  };

  const seen: number[] = [];
  let total = 0;
  for await (const listed of createGitHubClient("t").runs("owner/name", new Date(start + 6 * 3_600_000), new Date(start + 300 * 60_000))) {
    seen.push(...listed.runs.map((run) => run.id));
    total = listed.total;
  }
  assert.match(asked[0]!, /^2026-01-01T00:00:00Z\.\./);
  assert.deepEqual(seen, Array.from({ length: 250 }, (_, index) => 250 - index));
  assert.equal(total, 250);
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
