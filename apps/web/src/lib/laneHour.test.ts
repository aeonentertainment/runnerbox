import assert from "node:assert/strict";
import { test } from "node:test";
import type { RunnerLane } from "@runnerbox/contracts";
import { busyShare, spanLook } from "./laneHour.ts";

const NOW = Date.parse("2026-06-10T12:00:00Z");
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const job = (from: number, to: number, failed?: boolean): RunnerLane["spans"][number] => ({ state: "job", start: ago(from), end: ago(to), job: "ci / test", ...(failed === undefined ? {} : { run: { repo: "owner/name", jobId: 1, failed } }) });

test("a job that ended as the server answered still reads as how it ended", () => {
  assert.equal(spanLook(job(10, 0, true), NOW), "failed");
  assert.equal(spanLook(job(10, 0), NOW), "running");
  // An older server doesn't say how a job ended.
  assert.equal(spanLook(job(20, 10), NOW), "finished");
});

test("the busy share counts only the part of a job inside the hour", () => {
  assert.equal(busyShare([{ kind: "linux", slot: 1, spans: [job(90, 30, false)] }, { kind: "linux", slot: 2, spans: [] }], NOW), 0.25);
});
