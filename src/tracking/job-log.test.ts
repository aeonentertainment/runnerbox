import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { GitHubJob } from "../github/github-client.ts";
import { createJobLog } from "./job-log.ts";
import { toJobRecord } from "./job-record.ts";

const job: GitHubJob = {
  id: 10,
  run_id: 1,
  run_attempt: 1,
  name: "test",
  conclusion: "success",
  created_at: "2026-01-02T00:00:00Z",
  started_at: "2026-01-02T00:00:01Z",
  completed_at: "2026-01-02T00:01:00Z",
  runner_name: "box-1",
  labels: ["box"],
  head_branch: "main",
  workflow_name: "ci",
};

test("a line cut short by an earlier write doesn't take the next record with it", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "job-log-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const log = createJobLog(join(dir, "owner__name.ndjson"));
  const record = toJobRecord("owner/name", job, 1);
  await writeFile(log.path, JSON.stringify(record).slice(0, 40));
  t.mock.method(console, "error", () => {});

  await log.append([record]);
  assert.deepEqual((await log.read()).map(({ jobId }) => jobId), [10]);
});
