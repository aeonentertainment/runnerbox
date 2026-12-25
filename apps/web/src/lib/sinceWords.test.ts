import assert from "node:assert/strict";
import { test } from "node:test";
import type { HistorySyncView, InstallExplained, RunnerTile, SinceFacts } from "@runnerbox/contracts";
import { combineSince, downWords, type MachineAnswer, sinceWords } from "./sinceWords.ts";

const days = [
  { from: "2026-12-20T09:00:00Z", to: "2026-12-21T09:00:00Z", label: "yesterday at 9:00" },
  { from: "2026-12-19T09:00:00Z", to: "2026-12-20T09:00:00Z", label: "Saturday at 9:00" },
  { from: "2026-12-18T09:00:00Z", to: "2026-12-19T09:00:00Z", label: "Friday at 9:00" },
];
const ALL_CLEAR = /\b(well|nothing|none)\b/i;

const window = (ran: number, failed: number, yours: number | null, extra: { passed?: number; active?: boolean } = {}) => ({ ran, passed: extra.passed ?? ran - failed, failed, yours, active: extra.active ?? true });
const same = (count: ReturnType<typeof window>) => [count, count, count];
const install = (...states: ReadonlyArray<RunnerTile["state"]>): InstallExplained => ({
  install: "example",
  stale: false,
  headline: "",
  memory: { _tag: "none", why: "" },
  runners: states.map((state, slot) => ({ kind: slot === 0 ? "docker" : "linux", slot, state, phase: "registered", job: null, why: null, since: "2026-12-21T07:00:00Z" })),
  lanes: [],
  kinds: [],
  episodes: [],
});
// History read in full back to a week ago, last read at `readAt`.
const synced = (repos: ReadonlyArray<string>, readAt = "2026-12-21T07:30:00Z"): HistorySyncView => ({ canRead: true, pausedUntil: null, repos: repos.map((repo) => ({ repo, reading: false, added: 0, writtenAt: null, readAt, readBackTo: "2026-12-14T09:00:00Z", complete: true, problem: null })) });
const name = (windows: ReturnType<typeof same>) => [{ repo: "owner/name", windows }];
const machine = (repos: SinceFacts["repos"], extra: Partial<MachineAnswer> = {}, signedIn = "octocat"): MachineAnswer => ({
  connected: true,
  facts: { repos, signedIn },
  sync: synced(repos.map((repo) => repo.repo)),
  runners: [{ name: "example", live: true, install: install("ready", "running") }],
  ...extra,
});
const say = (answers: ReadonlyArray<MachineAnswer>) => {
  const line = combineSince(days, answers);
  return line === null ? null : sinceWords(line);
};

test("the line says what happened, then what's down, and never an all-clear", () => {
  assert.deepEqual(say([machine(name(same(window(33, 4, 3))))]), { tone: "bad", text: "Since yesterday at 9:00, 33 jobs ran and 4 failed, 3 of them on your pull requests." });
  assert.deepEqual(say([machine(name(same(window(33, 0, 0))))]), { tone: "good", text: "Since yesterday at 9:00, 33 jobs ran and all passed." });
  const down = machine(name(same(window(33, 1, 0))), { runners: [{ name: "example", live: true, install: install("retrying", "ready") }] });
  assert.deepEqual(say([down]), { tone: "bad", text: "Since yesterday at 9:00, 33 jobs ran and 1 failed. The docker runners on example are down." });
  // No job known: no line, and so no dot, unless something is down.
  assert.equal(say([machine([])]), null);
  assert.equal(say([machine(name(same(window(0, 0, null, { active: false }))))]), null);
  assert.equal(say([machine([], { runners: [{ name: "example", live: true, install: install("retrying", "retrying") }] })])?.text, "No job runs on example.");
});

test("counts wait for every connected machine's fresh answer, and say when history isn't read in full", () => {
  const counted = machine(name(same(window(10, 0, 0))));
  const asking = { ...machine([]), facts: null };
  assert.equal(say([counted, asking]), null);
  // A machine that isn't connected isn't waited for.
  assert.match(say([counted, { ...asking, connected: false }])?.text ?? "", /^Since yesterday at 9:00, 10 jobs ran and all passed\.$/);
  const sync = synced(["owner/name"]);
  const repo = sync.repos[0]!;
  for (const [part, unread] of [
    ["being read", { ...repo, reading: true }],
    ["stopped short", { ...repo, problem: "GitHub refused the token." }],
    ["read back only to after the morning", { ...repo, readBackTo: "2026-12-21T06:00:00Z" }],
  ] as const) {
    const said = say([machine(name(same(window(10, 0, 0))), { sync: { ...sync, repos: [unread] } })]);
    assert.deepEqual(said, { tone: "quiet", text: "Since yesterday at 9:00, 10 jobs ran. History of owner/name isn't read in full." }, part);
  }
  assert.match(say([machine(name(same(window(10, 0, 0))), { sync: null })])?.text ?? "", /isn't read in full/);
});

test("a repository two machines keep is counted from the one that read it last", () => {
  const older = machine(name(same(window(5, 0, 0))), { sync: synced(["owner/name"], "2026-12-21T06:00:00Z") });
  const newer = machine(name(same(window(7, 1, 0))), { sync: synced(["owner/name"], "2026-12-21T07:45:00Z") });
  assert.match(say([older, newer])?.text ?? "", /7 jobs ran and 1 failed/);
  assert.match(say([newer, older])?.text ?? "", /7 jobs ran and 1 failed/);
});

test("smaller truths: cancelled isn't passed, a quiet weekend counts from Friday, two people mean no yours", () => {
  assert.equal(say([machine(name(same(window(10, 0, 0, { passed: 8 }))))])?.text, "Since yesterday at 9:00, 10 jobs ran.");
  const weekend = [window(0, 0, 0, { active: false }), window(0, 0, 0, { active: false }), window(40, 1, 1)];
  assert.match(say([machine(name(weekend))])?.text ?? "", /^Since Friday at 9:00, 40 jobs ran and 1 failed, 1 of them on your pull request\.$/);
  const theirs = machine([{ repo: "owner/other", windows: same(window(5, 1, 1)) }], {}, "someone");
  assert.equal(say([machine(name(same(window(5, 1, 1)))), theirs])?.text, "Since yesterday at 9:00, 10 jobs ran and 2 failed.");
  // A failure whose owner isn't known leaves "yours" out.
  assert.equal(say([machine(name(same(window(5, 1, null))))])?.text, "Since yesterday at 9:00, 5 jobs ran and 1 failed.");
});

test("paused for memory and stopped on purpose aren't down, and nothing reads as all-clear", () => {
  for (const states of [["stepped_aside", "stepped_aside"], ["stopped", "stopped"], ["stopped", "stepped_aside"], ["starting", "ready"]] as const) {
    assert.equal(downWords({ name: "example", live: true, install: install(...states) }), null, states.join());
  }
  assert.equal(downWords({ name: "example", live: true, install: install("retrying", "ready", "ready") }), "The docker runners on example are down.");
  for (const said of [say([machine(name(same(window(3, 0, 0))))]), say([machine(name(same(window(3, 1, 0))))])]) assert.doesNotMatch(said?.text ?? "", ALL_CLEAR);
});
