import assert from "node:assert/strict";
import { test } from "node:test";
import type { KindState } from "@runnerbox/contracts";
import { imageStatus, oldToolNote } from "./imageFacts.ts";

const DAY = 86_400_000;
const now = Date.parse("2026-11-15T12:00:00Z");
const ago = (ms: number) => new Date(now - ms).toISOString();
const kind: typeof KindState.Type = {
  name: "linux",
  label: "example-linux",
  image: "app-ci:aaaaaaaaaaaa",
  building: null,
  buildingSince: null,
  buildFailedAt: null,
  rebuildDays: 7,
  builtAt: ago(3 * DAY),
  tools: [],
  slots: [],
};

test("an image's word follows what's happening to it, a build first", () => {
  const word = (changes: Partial<typeof KindState.Type>) => imageStatus({ ...kind, ...changes }, now, 6 * 60_000)?.word ?? null;
  assert.equal(word({}), "Fresh");
  assert.equal(word({ builtAt: ago(8 * DAY) }), "Rebuild due");
  assert.equal(word({ rebuildDays: null }), "Built 3 days ago");
  assert.equal(word({ buildFailedAt: ago(60_000) }), "Rebuild failed");
  assert.equal(word({ building: "app-ci:bbbbbbbbbbbb", buildingSince: ago(2 * 60_000), buildFailedAt: ago(DAY) }), "Rebuilding");
  assert.equal(word({ image: null, buildFailedAt: ago(60_000), builtAt: null }), "Build failed");
  assert.equal(word({ builtAt: null }), null);
});

test("an image goes due when the machine's period turns, however young it is", () => {
  const week = 7 * DAY;
  const boundary = Math.floor(now / week) * week;
  const at = (ms: number) => new Date(ms).toISOString();
  assert.equal(imageStatus({ ...kind, builtAt: at(boundary - 2 * DAY) }, boundary + 3_600_000, null)?.word, "Rebuild due");
  assert.equal(imageStatus({ ...kind, builtAt: at(boundary + 60_000) }, boundary + 3_600_000, null)?.word, "Fresh");
});

test("a failed rebuild never says jobs stopped while an image still serves them", () => {
  const failed = { ...kind, buildFailedAt: ago(60_000) };
  assert.match(imageStatus({ ...failed, builtAt: null }, now, null)?.sentence ?? "", /^Jobs still run on the current one\./);
  assert.match(imageStatus({ ...failed, image: null, builtAt: null }, now, null)?.sentence ?? "", /^These runners take no jobs/);
});

test("a build in progress says how far it is against its typical length, and never claims done", () => {
  const building = { ...kind, building: "app-ci:bbbbbbbbbbbb", buildingSince: ago(2 * 60_000) };
  assert.equal(imageStatus(building, now, 6 * 60_000)?.sentence, "2m in, typically 6m. Jobs keep the current image until it's done.");
  assert.equal(imageStatus({ ...building, buildingSince: ago(20 * 60_000) }, now, 6 * 60_000)?.progress, 0.95);
  assert.equal(imageStatus(building, now, null)?.progress, null);
});

test("a tool is old only when its newest release came more than half a year after the installed one", () => {
  const gh = { name: "gh", version: "2.45.0", releasedAt: "2024-02-07T00:00:00Z", newest: { version: "2.83.0", releasedAt: "2026-11-01T00:00:00Z" } };
  assert.match(oldToolNote(gh) ?? "", /^gh 2\.45\.0 is from .*2024, and the newest is 2\.83\.0, from .*2026\./);
  assert.equal(oldToolNote({ ...gh, newest: { version: "2.46.0", releasedAt: "2024-03-01T00:00:00Z" } }), null, "a month behind isn't old");
  assert.equal(oldToolNote({ ...gh, newest: { ...gh.newest, version: "2.45.0" } }), null, "the newest itself isn't old");
  assert.equal(oldToolNote({ name: "gh", version: "2.45.0" }), null, "no dates yet, nothing said");
});

test("a runner is old as soon as a newer one is out, since GitHub stops sending it jobs some weeks later", () => {
  const runner = { name: "runner", version: "2.338.2", releasedAt: "2026-10-20T00:00:00Z", newest: { version: "2.339.1", releasedAt: "2026-12-16T00:00:00Z" } };
  assert.match(oldToolNote(runner) ?? "", /^runner 2\.338\.2 is behind 2\.339\.1\. GitHub stops sending jobs to a runner some weeks after a newer one comes out/);
  assert.equal(oldToolNote({ ...runner, newest: { ...runner.newest, version: "2.338.2" } }), null, "the newest itself isn't old");
  assert.equal(oldToolNote({ name: "runner", version: "2.338.2" }), null, "no dates yet, nothing said");
  assert.equal(oldToolNote({ ...runner, version: "2.339.1", newest: { version: "2.339.0", releasedAt: "2026-12-10T00:00:00Z" } }), null, "a day-old newest from before an upgrade isn't newer");
  assert.equal(oldToolNote({ ...runner, version: "2.339.10", newest: { version: "2.339.9", releasedAt: "2026-12-10T00:00:00Z" } }), null, "versions compare by number, not text");
  assert.match(oldToolNote({ name: "runner", version: "2.338.2", newest: runner.newest }) ?? "", /is behind 2\.339\.1/, "the installed release's own date isn't needed");
});

test("a Mac's runner that isn't the one runnerbox installs is old, with the Mac's steps, even before GitHub is asked", () => {
  const steps = /Run `runnerbox host render` and its setup\.sh again/;
  assert.match(oldToolNote({ name: "runner", version: "2.338.2", pinned: "2.339.1" }) ?? "", /^runner 2\.338\.2 isn't 2\.339\.1, the one this runnerbox installs\./);
  assert.match(oldToolNote({ name: "runner", version: "2.338.2", pinned: "2.339.1" }) ?? "", steps);
  assert.match(oldToolNote({ name: "runner", version: null, pinned: "2.339.1" }) ?? "", /^The runner on this Mac isn't 2\.339\.1/);
  assert.equal(oldToolNote({ name: "runner", version: "2.339.1", pinned: "2.339.1" }), null);
  const behind = oldToolNote({ name: "runner", version: "2.339.1", pinned: "2.339.1", newest: { version: "2.340.0", releasedAt: "2027-01-20T00:00:00Z" } }) ?? "";
  assert.match(behind, steps);
  assert.doesNotMatch(behind, /runnerbox-base/);
});
