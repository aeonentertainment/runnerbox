import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { createJobLog } from "./job-log.ts";
import { syncForReport } from "./sync-for-report.ts";

const realFetch = globalThis.fetch;
const realToken = process.env.GITHUB_TOKEN;
afterEach(() => {
  globalThis.fetch = realFetch;
  if (realToken === undefined) delete process.env.GITHUB_TOKEN;
  else process.env.GITHUB_TOKEN = realToken;
  process.exitCode = 0;
});

test("a read that runs out of its budget reports from the newest jobs and says how to read on", async () => {
  process.env.GITHUB_TOKEN = "t";
  const until = new Date("2026-01-08T00:00:00Z");
  const runs = Array.from({ length: 60 }, (_, index) => {
    const created = new Date(until.getTime() - (index + 1) * 60_000).toISOString();
    return { id: 60 - index, run_attempt: 1, created_at: created, updated_at: created, conclusion: "success" };
  });
  // Each run's jobs take a while, so only the newest are read in the budget.
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/actions/runs")) return new Response(JSON.stringify({ total_count: runs.length, workflow_runs: url.searchParams.get("created")!.startsWith("2026-01-01") ? runs : [] }));
    await new Promise((resolve, reject) => {
      setTimeout(resolve, 200);
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
    });
    const runId = Number(url.pathname.split("/").at(-2));
    const run = runs.find((each) => each.id === runId)!;
    const job = { id: runId * 10, run_id: runId, run_attempt: 1, name: "test", conclusion: "success", created_at: run.created_at, started_at: run.created_at, completed_at: run.created_at, runner_name: "box", labels: ["box"], head_branch: "main", workflow_name: "ci" };
    return new Response(JSON.stringify({ jobs: [job] }));
  };

  const dir = mkdtempSync(join(tmpdir(), "runnerbox-report-"));
  try {
    const store = createJobLog(join(dir, "owner__name.ndjson"));
    const result = await syncForReport({ repo: "owner/name", label: "owner/name", days: 7, since: new Date("2026-01-01T00:00:00Z"), until, store, budgetMs: 1000 });
    assert.equal(result.complete, false);
    assert.match(result.note ?? "", /^That's the first 1 second of reading, from the newest jobs\. The report covers every run back to .*Run it again to read on from there, or add --full/);
    // Every run from the newest back to where it says was stored.
    const stored = new Set((await store.read()).map((record) => record.runId));
    const { readSince } = result;
    assert.ok(readSince !== null);
    assert.ok(runs.filter((run) => run.created_at >= readSince).every((run) => stored.has(run.id)));
    assert.ok(stored.size < runs.length);
    assert.notEqual(process.exitCode, 130);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
