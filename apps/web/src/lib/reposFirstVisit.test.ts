import assert from "node:assert/strict";
import { test } from "node:test";
import { nextFirstVisit } from "./reposFirstVisit.ts";

const app = { name: "RunnerBox", slug: "runnerbox" };
const view = (reviewed: ReadonlyArray<boolean>, change: { app?: typeof app | null; canConfigure?: boolean } = {}) => ({
  app,
  canConfigure: true,
  repos: reviewed.map((review, index) => ({ repo: `owner/name${index}`, review })),
  ...change,
});

test("the page asks a session that may turn review on, while no repository has it", () => {
  assert.equal(nextFirstVisit("undecided", view([false, false])), "ask");
  assert.equal(nextFirstVisit("undecided", view([false, true])), "settled");
  assert.equal(nextFirstVisit("undecided", view([false], { canConfigure: false })), "settled");
});

test("nothing is decided before the machine is signed in to GitHub with the App on a repository", () => {
  assert.equal(nextFirstVisit("undecided", null), "undecided");
  assert.equal(nextFirstVisit("undecided", view([false], { app: null })), "undecided");
  assert.equal(nextFirstVisit("undecided", view([])), "undecided");
});

test("once asked or settled, it never asks again in the session, even when every repository is off", () => {
  assert.equal(nextFirstVisit("settled", view([false, false])), "settled");
  assert.equal(nextFirstVisit("ask", view([true, false])), "ask");
});
