import assert from "node:assert/strict";
import { test } from "node:test";
import type { InboxCostLevel, InboxItem } from "@runnerbox/contracts";
import type { ItemRow } from "./inboxRows.ts";
import { itemStatusWords } from "./inboxWords.ts";

const item: InboxItem = {
  id: "slow",
  kind: "slow_job",
  group: "needs_you",
  quiet: null,
  verdict: null,
  repo: "owner/name",
  install: null,
  title: "The check got slower",
  happened: "",
  why: "",
  action: "",
  at: "2026-01-01T00:00:00Z",
  evidence: { reasons: [], steps: [], attempts: [], machine: null, launcher: [], durations: [], breakdown: [] },
};
const failing = (level?: InboxCostLevel): ItemRow => ({ id: "slow", item: level ? { ...item, cost: { level, text: "" } } : item, newestOn: "a", copies: [], status: "failing" });

test("only an item that blocks something, or one that doesn't say, reads as failing", () => {
  assert.equal(itemStatusWords(failing("blocking")).label, "Failing");
  assert.equal(itemStatusWords(failing()).label, "Failing");
  assert.equal(itemStatusWords(failing("slower")).label, "Worth a look");
  assert.equal(itemStatusWords(failing("nothing_yet")).label, "Worth a look");
});
