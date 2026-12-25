import assert from "node:assert/strict";
import { test } from "node:test";
import { baseNotes } from "./baseNotes.ts";

test("a current base says nothing, and one runnerbox didn't build says how to hand it over", () => {
  const since = "2026-12-25T00:00:00Z";
  const notes = baseNotes([
    { name: "runnerbox-base", status: "not_ours", since },
    { name: "runnerbox-dev", status: "current", since },
  ]);
  assert.deepEqual(notes.map((note) => note.name), ["runnerbox-base"]);
  assert.match(notes[0]?.text ?? "", /docker image rm runnerbox-base/);
});
