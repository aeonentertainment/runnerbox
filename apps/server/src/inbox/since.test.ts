import assert from "node:assert/strict";
import { test } from "node:test";
import type { JobRecord } from "runnerbox/src/tracking/job-record.ts";
import { sinceFacts } from "./since.ts";

const HOUR = 3_600_000;
// A Monday at 8:00; the days start at 9:00, newest first: Sunday, Saturday, Friday.
const NOW = Date.parse("2026-12-21T08:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();
const days = [1, 2, 3].map((back) => ({ from: iso(NOW - back * 24 * HOUR + HOUR), to: iso(NOW - (back - 1) * 24 * HOUR + HOUR) }));

let nextId = 1;
const job = (at: number, conclusion: string | null, extra: Partial<JobRecord> = {}): JobRecord => ({
  v: 1, repo: "owner/name", workflow: "ci", job: "test", jobId: nextId++, runId: nextId, attempt: 1, branch: "main", conclusion, runner: "example-linux-1", labels: ["self-hosted"],
  createdAt: iso(at - 60_000), startedAt: iso(at - 60_000), completedAt: conclusion === null ? null : iso(at), steps: [], ...extra,
});

test("each repository counts as the daily totals do, and a quiet weekend reaches back to Friday", () => {
  const friday = NOW - 70 * HOUR;
  const jobs = [
    job(friday, "success"),
    job(friday + HOUR, "failure", { headSha: "a".repeat(40) }),
    job(friday + HOUR, "timed_out", { headSha: "b".repeat(40) }),
    // Cancelled with a runner counts as ran; timed out without one, and skipped, don't.
    job(friday, "cancelled"),
    job(friday, "timed_out", { runner: null }),
    job(friday, "skipped"),
    job(friday, "success", { repo: "owner/other" }),
  ];
  const openPulls = new Map([["owner/name", [{ number: 42, author: "octocat", headSha: "a".repeat(40) }]]]);
  const facts = sinceFacts({ jobs, openPulls, login: "Octocat" }, days);
  assert.deepEqual(facts.repos.map((each) => each.repo), ["owner/name", "owner/other"]);
  const name = facts.repos[0]!.windows;
  assert.deepEqual(name.map((window) => window.active), [false, false, true]);
  assert.deepEqual(name[2], { ran: 4, passed: 1, failed: 2, yours: 1, active: true });
  assert.equal(facts.signedIn, "Octocat");
  // A skipped job alone doesn't make a day count.
  assert.equal(sinceFacts({ jobs: [job(NOW - 2 * HOUR, "skipped")] }, [{ from: iso(NOW - 23 * HOUR), to: iso(NOW - HOUR) }]).repos[0]!.windows[0]!.active, false);
  // A failure whose commit isn't known could be anyone's, so whose they are isn't said.
  assert.equal(sinceFacts({ jobs: [...jobs, job(friday, "failure")], openPulls, login: "octocat" }, days).repos[0]!.windows[2]!.yours, null);
  // owner/other's pull requests weren't read, so whose its failures are isn't known.
  assert.equal(facts.repos[1]!.windows[2]!.yours, null);
  // Nor without the sign-in.
  assert.equal(sinceFacts({ jobs, openPulls, login: null }, days).repos[0]!.windows[2]!.yours, null);
});

test("a day is the two instants the client names, so a day an hour shorter still ends where it says", () => {
  const short = [{ from: iso(NOW - 23 * HOUR), to: iso(NOW - HOUR) }];
  assert.equal(sinceFacts({ jobs: [job(NOW - 30 * 60_000, "success")] }, short).repos[0]!.windows[0]!.active, false);
  assert.equal(sinceFacts({ jobs: [job(NOW - 2 * HOUR, "success")] }, short).repos[0]!.windows[0]!.active, true);
});
