import assert from "node:assert/strict";
import { test } from "node:test";
import { RPC_METHODS } from "@runnerbox/contracts";
import { AsyncResult } from "effect/reactivity";
import { answerOf, onlyUp, reviewsRead, setUpAcross, setUpFrom } from "./setUp.ts";

type View = { readonly repos: ReadonlyArray<{ readonly review: boolean }>; readonly problem: string | null };
const OFF: View = { repos: [{ review: false }], problem: null };
const answer = (over: Partial<{ may: boolean; value: View; failed: boolean }> = {}) => ({ may: true, value: undefined, failed: false, ...over });

test("only a good answer can say a thing isn't set up", () => {
  assert.equal(setUpFrom(answer({ value: OFF }), reviewsRead, false), "no");
  assert.equal(setUpFrom(answer({ value: { repos: [{ review: true }], problem: null } }), reviewsRead, false), "yes");
});

test("a session that may not ask is unknown at once", () => {
  assert.equal(setUpFrom(answer({ may: false }), reviewsRead, false), "unknown");
});

test("a failure, or a machine that can't be reached, is unknown, even beside an earlier answer", () => {
  assert.equal(setUpFrom(answer({ failed: true }), reviewsRead, false), "unknown");
  assert.equal(setUpFrom(answer({ failed: true, value: OFF }), reviewsRead, false), "unknown");
});

test("an answer that names a problem with itself is unknown", () => {
  assert.equal(setUpFrom(answer({ value: { repos: [], problem: "GitHub couldn't be reached." } }), reviewsRead, false), "unknown");
});

test("a machine still connecting is waited for, and one disconnected is unknown", () => {
  const nothing = AsyncResult.initial<View, never>();
  assert.equal(setUpFrom(answerOf("connecting", [], RPC_METHODS.reviewsStatus, nothing), reviewsRead, false), null);
  assert.equal(setUpFrom(answerOf("disconnected", [], RPC_METHODS.reviewsStatus, AsyncResult.success(OFF)), reviewsRead, false), "unknown");
  assert.equal(setUpFrom(answerOf("connected", ["history:read"], RPC_METHODS.reviewsStatus, AsyncResult.success(OFF)), reviewsRead, false), "no");
  assert.equal(setUpFrom(answerOf("connected", ["history:read"], RPC_METHODS.runnersExplain, nothing), reviewsRead, false), "unknown");
});

test("no answer is waited for, then unknown", () => {
  assert.equal(setUpFrom(answer(), reviewsRead, false), null);
  assert.equal(setUpFrom(answer(), reviewsRead, true), "unknown");
});

test("across machines, one yes is enough, and no needs every one", () => {
  assert.equal(setUpAcross(["no", null, "yes"]), "yes");
  assert.equal(setUpAcross(["no", null]), null);
  assert.equal(setUpAcross(["no", "unknown"]), "unknown");
  assert.equal(setUpAcross(["no", "no"]), "no");
});

test("a part left out comes in once there's something for it, and a part shown never goes", () => {
  const seen = [null, false, null, true, false, null].reduce<Array<boolean | null>>((shown, now) => [...shown, onlyUp(shown.at(-1) ?? null, now)], []);
  assert.deepEqual(seen, [null, false, false, true, true, true]);
});
