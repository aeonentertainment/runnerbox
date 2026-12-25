import assert from "node:assert/strict";
import { test } from "node:test";
import type { InstallState } from "@runnerbox/contracts";
import { runnerItems } from "./runnerItems.ts";

const DAY = 86_400_000;
const NOW = Date.parse("2027-01-01T00:00:00Z");
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();
const RELEASE = { repository: "owner/name", version: "0.2.0" };
type Kind = InstallState["kinds"][number];
const kind = (name: string, version: string | null, extra: Partial<Kind> = {}): Kind => ({ name, label: `example-${name}`, image: "runnerbox-base", building: null, tools: [{ name: "runner", version }], slots: [], ...extra });
const install = (kinds: Kind[], extra: Partial<InstallState> = {}): InstallState => ({
  install: "example",
  pid: 1,
  startedAt: ago(2),
  updatedAt: ago(0),
  stopping: false,
  stale: false,
  version: "0.2.0",
  newestRunner: { version: "2.339.1", releasedAt: ago(16), checkedAt: ago(0) },
  kinds,
  ...extra,
});
const ends = (version: string, days: number) => ({ runnerEnd: { version, endsAt: new Date(NOW + days * DAY).toISOString(), checkedAt: ago(0) } });
const items = (installs: InstallState[], now = NOW, release = RELEASE) => runnerItems(installs, now, release);

test("the date GitHub set for a kind's runner is said once it's near, and blocks once past", () => {
  assert.deepEqual(items([install([kind("linux", "2.338.0", ends("2.338.0", 40))])]), []);
  const [soon] = items([install([kind("linux", "2.338.0", ends("2.338.0", 3))])]);
  assert.deepEqual([soon?.group, soon?.title, soon?.cost?.level], ["needs_you", "GitHub stops sending jobs to example's runners on January 4, 2027", "nothing_yet"]);
  const [past] = items([install([kind("linux", "2.338.0", ends("2.338.0", -1))])]);
  assert.deepEqual([past?.cost?.level, past?.at], ["blocking", new Date(NOW - DAY).toISOString()]);
});

test("each kind keeps its own date: only the kinds past theirs block, and a later kind's date moves the item's time", () => {
  const machine = install([kind("linux", "2.337.0", ends("2.337.0", -2)), kind("light", "2.338.0", ends("2.338.0", 3))]);
  const [now] = items([machine]);
  assert.equal(now?.title, "GitHub stopped sending jobs to the linux runners on example, and stops sending jobs to the light runners on example on January 4, 2027");
  assert.equal(now?.cost?.text, "No jobs reach the linux runners on example");
  const [later] = items([machine], NOW + 4 * DAY);
  assert.ok(Date.parse(later?.at ?? "") > Date.parse(now?.at ?? ""), "the light runners' date ends a snooze");
});

test("with no date from GitHub, a newer runner out over 30 days is a quiet line that never blocks, and its time holds", () => {
  const none = { runnerEnd: { version: "2.338.2", endsAt: null, checkedAt: ago(0) } };
  assert.deepEqual(items([install([kind("linux", "2.338.2", none)])]), [], "16 days isn't long enough");
  const late = install([kind("linux", "2.338.2", none)], { newestRunner: { version: "2.339.1", releasedAt: ago(40), checkedAt: ago(0) } });
  const [first] = items([late]);
  const [again] = items([late], NOW + DAY);
  assert.deepEqual([first?.group, first?.quiet, first?.cost], ["quiet", "runner_newer", undefined]);
  assert.equal(first?.at, again?.at);
  assert.deepEqual(items([install([kind("linux", "2.339.1")], { newestRunner: { version: "2.339.0", releasedAt: ago(60), checkedAt: ago(0) } })]), [], "an older newest never reads as newer");
});

test("a Mac's runner that isn't its runnerbox's is quiet, with a time no later than now", () => {
  const mac = install([kind("mac", "2.338.2", { image: null, tools: [{ name: "runner", version: "2.338.2", pinned: "2.339.1" }] })]);
  const [item] = items([mac]);
  assert.match(item?.action ?? "", /runnerbox host render/);
  assert.ok(Date.parse(item?.at ?? "") <= NOW);
});

test("only the kinds really behind are named, with the commands that rebuild what they use", () => {
  const [item] = items([install([kind("linux", "2.339.1"), kind("dev", "2.338.0", { image: "runnerbox-dev", ...ends("2.338.0", 3) })])]);
  assert.match(item?.title ?? "", /the dev runners on example/);
  assert.match(item?.action ?? "", /docker build -t runnerbox-base https:\/\/github\.com\/owner\/name\.git#v0\.2\.0:image`, then `docker build -t runnerbox-dev https:\/\/github\.com\/owner\/name\.git#v0\.2\.0:image\/dev`/);
});

test("runners on an older release than the server's are told to restart first, and a server rolled back says nothing of it", () => {
  const behind = [install([kind("linux", "2.338.0", ends("2.338.0", 3))], { version: "0.1.0" })];
  assert.match(items(behind)[0]?.action ?? "", /started on 0\.1\.0, and use the newer one only once they restart/);
  assert.doesNotMatch(items(behind, NOW, { repository: "owner/name", version: "0.0.9" })[0]?.action ?? "", /restart/);
});

test("with job VMs the advice says to restart up after the rebuild, and nightlies compare as the updater does", () => {
  const [item] = items([install([kind("linux", "2.338.0", { runsIn: "job_vm", ...ends("2.338.0", 3) })])]);
  assert.match(item?.action ?? "", /Then restart `up`, since job VMs take an image built in the builder by hand only once it restarts\./);
  const nightly = [install([kind("linux", "2.338.0", ends("2.338.0", 3))], { version: "0.3.0-nightly.20261224.40" })];
  assert.match(items(nightly, NOW, { repository: "owner/name", version: "0.3.0-nightly.20261225.41" })[0]?.action ?? "", /started on 0\.3\.0-nightly\.20261224\.40/);
  assert.doesNotMatch(items(nightly, NOW, { repository: "owner/name", version: "0.3.0-nightly.20261223.39" })[0]?.action ?? "", /restart/);
});
