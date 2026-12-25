import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { GitHubRefused } from "./github-refused.ts";
import { anyRunnerBusy, mintRegistration, removeDeadRunners, removeRunner } from "./runner-registration.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function captureRequests(status = 201) {
  const urls: string[] = [];
  const bodies: unknown[] = [];
  globalThis.fetch = async (input, init) => {
    urls.push(`${init?.method} ${input}`);
    if (init?.body) bodies.push(JSON.parse(String(init.body)));
    return new Response(status === 204 ? null : JSON.stringify({ encoded_jit_config: "jit", runner: { id: 7 } }), { status });
  };
  return { urls, bodies };
}

const request = { token: "t", runnerName: "box-1-1", label: "box" };

test("mints at the org or repo level with the configured label", async () => {
  const { urls, bodies } = captureRequests();

  assert.deepEqual(await mintRegistration({ ...request, scope: { org: "acme" } }), { runnerId: 7, jitConfig: "jit" });
  await mintRegistration({ ...request, scope: { repo: "acme/app" } });

  assert.deepEqual(urls, [
    "POST https://api.github.com/orgs/acme/actions/runners/generate-jitconfig",
    "POST https://api.github.com/repos/acme/app/actions/runners/generate-jitconfig",
  ]);
  assert.deepEqual(bodies[0], {
    name: "box-1-1",
    runner_group_id: 1,
    labels: ["self-hosted", "box"],
    work_folder: "_work",
  });
});

test("a refused mint reports the status and not the token", async () => {
  captureRequests(401);
  await assert.rejects(mintRegistration({ ...request, token: "secret-token", scope: { org: "acme" } }), (error: Error) => {
    assert.equal(error.message, "GitHub returned 401");
    return true;
  });
});

test("removes a runner by id in the same scope it was minted in", async () => {
  const { urls } = captureRequests(204);
  assert.equal(await removeRunner({ token: "t", scope: { repo: "acme/app" }, runnerId: 7 }), "removed");
  assert.deepEqual(urls, ["DELETE https://api.github.com/repos/acme/app/actions/runners/7"]);
});

test("a runner on a job reads as busy, one GitHub no longer has as gone, and anything else fails", async () => {
  const remove = () => removeRunner({ token: "t", scope: { org: "acme" }, runnerId: 7 });
  captureRequests(422);
  assert.equal(await remove(), "busy");
  captureRequests(404);
  assert.equal(await remove(), "gone");
  captureRequests(502);
  await assert.rejects(remove(), /GitHub returned 502/);
});

test("a refused removal says how long GitHub asked to wait, and a removal that hangs is given up on", async () => {
  let signal: AbortSignal | null | undefined;
  globalThis.fetch = async (_input, init) => {
    signal = init?.signal;
    return new Response(null, { status: 403, headers: { "retry-after": "60" } });
  };
  await assert.rejects(removeRunner({ token: "t", scope: { org: "acme" }, runnerId: 7 }), (error: unknown) => error instanceof GitHubRefused && error.retryAfterMs === 60_000);
  assert.ok(signal instanceof AbortSignal, "the request has a deadline");
});

test("a change waiting for idle sees only this install's runners as busy, and an unanswered question as busy", async () => {
  const runners = [1, 2, 3].map((id) => ({ id, name: `box-linux-${id}-1700000000`, status: "online", busy: id === 2 }));
  globalThis.fetch = async () => new Response(JSON.stringify({ total_count: 3, runners }), { status: 200 });
  const scope = { repo: "owner/name" };
  assert.equal(await anyRunnerBusy({ scope, token: "t", runnerIds: [1, 3] }), false, "another install's busy runner doesn't count");
  assert.equal(await anyRunnerBusy({ scope, token: "t", runnerIds: [1, 2] }), true);
  assert.equal(await anyRunnerBusy({ scope, token: "t", runnerIds: [] }), false);
  globalThis.fetch = async () => new Response("", { status: 502 });
  await assert.rejects(anyRunnerBusy({ scope, token: "t", runnerIds: [1] }), /502/);
});

test("removes only runners an earlier up left behind: this kind's, offline, idle and older than this one", async () => {
  const before = 1_700_000_500;
  const runner = (id: number, name: string, { status = "offline", busy = false } = {}) => ({ id, name, status, busy });
  const others = Array.from({ length: 96 }, (_, index) => runner(100 + index, `someone-else-${index}`));
  const pages = [
    [
      runner(1, "box-linux-1-1700000000"),
      runner(2, "box-linux-2-1700000000", { status: "online" }),
      runner(3, "box-linux-3-1700000000", { busy: true }),
      // Registered by this run, and not connected yet.
      runner(4, "box-linux-4-1700000500"),
      ...others,
    ],
    [
      runner(5, "box-light-1-1700000000"),
      runner(6, "other-box-linux-1-1700000000"),
      runner(7, "box-linux-2-1-1700000000"),
      runner(8, "box-linux"),
      // GitHub refuses this one, which doesn't stop the next.
      runner(9, "box-linux-5-1700000000"),
      runner(10, "box-linux-6-1700000000"),
    ],
  ];
  const deleted: string[] = [];
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    if (init?.method !== "DELETE") return new Response(JSON.stringify({ runners: pages[Number(url.searchParams.get("page")) - 1] ?? [] }));
    deleted.push(url.pathname);
    return new Response(null, { status: url.pathname.endsWith("/9") ? 422 : 204 });
  };

  const removed = await removeDeadRunners({ scope: { org: "example-org" }, token: "t", prefix: "box-linux", before });
  assert.deepEqual(removed, ["box-linux-1-1700000000", "box-linux-6-1700000000"]);
  assert.deepEqual(deleted, [1, 9, 10].map((id) => `/orgs/example-org/actions/runners/${id}`));
});
