import assert from "node:assert/strict";
import { test } from "node:test";
import { reviewOff } from "./reviewOff.ts";

const app = { name: "RunnerBox", slug: "runnerbox" };
const machine = (environmentId: string, change: { app?: typeof app | null; reviewed?: boolean; canConfigure?: boolean } = {}) => ({
  environmentId,
  view: { app: change.app === undefined ? app : change.app, canConfigure: change.canConfigure ?? true, repos: [{ repo: "owner/name", review: change.reviewed ?? false }] },
});

test("a machine not signed in to GitHub doesn't make review read as off", () => {
  assert.equal(reviewOff([], "a"), null);
  assert.equal(reviewOff([machine("a", { app: null })], "a"), null);
  assert.deepEqual(reviewOff([machine("a", { app: null }), machine("b")], "b"), { pick: true });
});

test("the line goes once any machine reviews a repository", () => {
  assert.equal(reviewOff([machine("a"), machine("b", { reviewed: true })], "a"), null);
});

test("the link shows only when the active machine could review and this session may change it", () => {
  assert.deepEqual(reviewOff([machine("a"), machine("b", { canConfigure: false })], "b"), { pick: false });
  assert.deepEqual(reviewOff([machine("a", { app: null }), machine("b")], "a"), { pick: false });
  assert.deepEqual(reviewOff([machine("a")], null), { pick: false });
});
