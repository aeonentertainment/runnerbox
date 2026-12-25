import assert from "node:assert/strict";
import { test } from "node:test";
import type { GitHubJob, WorkflowRun } from "../github/github-client.ts";
import { type JobRecord, toJobRecord } from "./job-record.ts";
import { type SyncProgress, syncJobs } from "./sync-jobs.ts";

function githubJob(id: number, runId: number, attempt: number): GitHubJob {
  return {
    id,
    run_id: runId,
    run_attempt: attempt,
    name: "test",
    conclusion: "success",
    created_at: "2026-01-02T00:00:00Z",
    started_at: "2026-01-02T00:00:01Z",
    completed_at: "2026-01-02T00:01:00Z",
    runner_name: "",
    labels: ["box"],
    head_branch: "main",
    workflow_name: "ci",
  };
}

// Run `id` was created `id` minutes after midnight, so a higher ID is newer.
const run = (id: number, attempt = 1): WorkflowRun => ({ id, run_attempt: attempt, created_at: new Date(Date.UTC(2026, 0, 2, 0, id)).toISOString(), updated_at: new Date(Date.UTC(2026, 0, 2, 0, id)).toISOString(), conclusion: "success" });
const newestFirst = (ids: number[]) => ids.toSorted((a, b) => b - a).map((id) => run(id));

function fakes(runs: WorkflowRun[], jobs: GitHubJob[], { failOn }: { failOn?: number } = {}) {
  const records: JobRecord[] = [];
  const calls: number[] = [];
  let reading = 0;
  let mostAtOnce = 0;
  return {
    records,
    calls,
    mostAtOnce: () => mostAtOnce,
    store: {
      lines: async () => [...records],
      append: async (fresh: readonly JobRecord[]) => void records.push(...fresh),
    },
    source: {
      async *runs() {
        for (let start = 0; start < runs.length || start === 0; start += 2) yield { runs: runs.slice(start, start + 2), total: runs.length };
      },
      jobs: async (_repo: string, runId: number) => {
        calls.push(runId);
        mostAtOnce = Math.max(mostAtOnce, ++reading);
        await new Promise((resolve) => setTimeout(resolve, 1));
        reading--;
        if (runId === failOn) throw new Error("stopped");
        return jobs.filter((job) => job.run_id === runId);
      },
    },
  };
}

const window = { repo: "owner/name", since: new Date("2026-01-01T12:00:00Z"), until: new Date("2026-01-03T01:00:00Z") };

test("a second sync fetches nothing new, and a rerun adds only its new jobs", async () => {
  const first = fakes([run(1)], [githubJob(10, 1, 1)]);
  assert.equal((await syncJobs({ ...window, source: first.source, store: first.store })).added, 1);
  assert.equal((await syncJobs({ ...window, source: first.source, store: first.store })).added, 0);
  assert.deepEqual(first.calls, [1]);

  const rerun = fakes([run(1, 2)], [githubJob(10, 1, 1), githubJob(11, 1, 2)]);
  await rerun.store.append(first.records);
  assert.equal((await syncJobs({ ...window, source: rerun.source, store: rerun.store })).added, 1);
  assert.deepEqual(rerun.records.map((record) => record.jobId), [10, 11]);
});

test("a run with an unfinished job waits for a later sync", async () => {
  const unfinished = { ...githubJob(11, 1, 2), conclusion: null };
  const { source, store, records } = fakes([run(1, 2)], [githubJob(10, 1, 1), unfinished]);

  assert.equal((await syncJobs({ ...window, source, store })).added, 0);
  assert.deepEqual(records, []);
});

test("runs are read newest first, a few at once", async () => {
  const ids = Array.from({ length: 12 }, (_, index) => index + 1);
  const { source, store, calls, mostAtOnce } = fakes(newestFirst(ids), ids.map((id) => githubJob(id * 10, id, 1)));

  const progress = await syncJobs({ ...window, source, store });
  assert.deepEqual(calls.slice(0, 4), [12, 11, 10, 9]);
  assert.ok(mostAtOnce() > 1 && mostAtOnce() <= 4, `${mostAtOnce()} at once`);
  assert.deepEqual(progress, { runs: 12, runsRead: 12, jobsRead: 12, added: 12, newestRead: 12, readSince: run(1).created_at });
});

test("a sync that stops says how far back it read without a gap, and the next one fills in the rest", async () => {
  const ids = Array.from({ length: 10 }, (_, index) => index + 1);
  const jobs = ids.map((id) => githubJob(id * 10, id, 1));
  const stopping = fakes(newestFirst(ids), jobs, { failOn: 7 });
  let last: SyncProgress | undefined;

  await assert.rejects(syncJobs({ ...window, source: stopping.source, store: stopping.store, onProgress: (progress) => (last = progress) }), /stopped/);
  // Runs 10 to 8 were read before 7 failed. Others already started may have been read too.
  assert.equal(last?.readSince, run(8).created_at);
  assert.equal(last?.newestRead, 3);
  assert.ok((last?.runsRead ?? 0) >= 3);

  const resumed = fakes(newestFirst(ids), jobs);
  await resumed.store.append(stopping.records);
  await syncJobs({ ...window, source: resumed.source, store: resumed.store });
  assert.ok(!resumed.calls.some((id) => stopping.records.some((record) => record.runId === id)), "nothing stored is fetched again");
  assert.deepEqual(resumed.records.map((record) => record.runId).toSorted((a, b) => a - b), ids);
});

test("a run stopped between others leaves the ones after it out of the unbroken stretch", async () => {
  const ids = [1, 2, 3, 4];
  for (const [failOn, newestRead] of [[3, 1], [4, 0]] as const) {
    const { source, store, records } = fakes(newestFirst(ids), ids.map((id) => githubJob(id * 10, id, 1)), { failOn });
    let last: SyncProgress | undefined;
    await assert.rejects(syncJobs({ ...window, source, store, onProgress: (progress) => (last = progress) }));
    assert.equal(records.length, 3);
    assert.deepEqual([last?.runsRead, last?.newestRead], [3, newestRead]);
  }
});

test("an empty runner name becomes null", async () => {
  const { source, store, records } = fakes([run(1)], [githubJob(10, 1, 1)]);
  await syncJobs({ ...window, source, store });
  assert.equal(records[0]?.runner, null);
});

test("a run whose write was cut short after one job gets the rest on the next sync", async () => {
  const { source, store, records } = fakes([run(1)], [githubJob(10, 1, 1), githubJob(11, 1, 1), githubJob(12, 1, 1)]);
  const diskFull = {
    ...store,
    append: async (fresh: readonly JobRecord[]) => {
      records.push(...fresh.slice(0, 1));
      throw new Error("ENOSPC");
    },
  };
  await assert.rejects(syncJobs({ ...window, source, store: diskFull }));

  assert.equal((await syncJobs({ ...window, source, store })).added, 2);
  assert.deepEqual(records.map((record) => record.jobId), [10, 11, 12]);
});

test("a rerun cut short in an earlier attempt's jobs gets the rest on the next sync", async () => {
  const { source, store, records } = fakes([run(1, 2)], [githubJob(20, 1, 2), githubJob(10, 1, 1), githubJob(11, 1, 1)]);
  const diskFull = {
    ...store,
    append: async (fresh: readonly JobRecord[]) => {
      records.push(...fresh.slice(0, 2));
      throw new Error("ENOSPC");
    },
  };
  await assert.rejects(syncJobs({ ...window, source, store: diskFull }));

  assert.equal((await syncJobs({ ...window, source, store })).added, 1);
  assert.deepEqual(records.map((record) => record.jobId), [20, 10, 11]);
});

test("an attempt synced before job counts were recorded isn't fetched again", async () => {
  const { source, store, records, calls } = fakes([run(1)], [githubJob(10, 1, 1), githubJob(11, 1, 1)]);
  const { runJobs: _, ...old } = toJobRecord("owner/name", githubJob(10, 1, 1), 2);
  records.push(old);

  assert.equal((await syncJobs({ ...window, source, store })).added, 0);
  assert.deepEqual(calls, []);
});

test("a job GitHub lists twice is stored once", async () => {
  const { source, store, records } = fakes([run(1)], [githubJob(10, 1, 1), githubJob(10, 1, 1)]);
  assert.equal((await syncJobs({ ...window, source, store })).added, 1);
  assert.equal((await syncJobs({ ...window, source, store })).added, 0);
  assert.deepEqual(records.map((record) => record.jobId), [10]);
});
