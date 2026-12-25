import assert from "node:assert/strict";
import { test } from "node:test";
import { handOff, relaunchArgs } from "./handOff.ts";

test("a relaunch carries the typed host once, in place of any it was handed before", () => {
  const args = relaunchArgs([".", "--runnerbox-connect-host=old.invalid"], "user@example.local");
  assert.deepEqual(args, [".", "--runnerbox-connect-host=user@example.local"]);
  const given = handOff(args ?? []);
  assert.equal(given.take(), "user@example.local");
  assert.equal(given.take(), null);
});

test("nothing that isn't an SSH host is carried or taken", () => {
  assert.equal(relaunchArgs(["."], "-oProxyCommand=sh"), null);
  assert.equal(handOff(["--runnerbox-connect-host=-oProxyCommand=sh"]).take(), null);
  assert.equal(handOff(["--runnerbox-connect-host="]).take(), null);
  assert.equal(handOff(["."]).take(), null);
});
