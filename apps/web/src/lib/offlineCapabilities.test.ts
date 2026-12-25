import assert from "node:assert/strict";
import { test } from "node:test";
import type { ConnectionState } from "@runnerbox/client-runtime";
import { offlineCapabilities } from "./offlineCapabilities.ts";

const offline = (reason: Extract<ConnectionState, { status: "disconnected" }>["reason"]): ConnectionState => ({ status: "disconnected", reason, message: "", retryAt: null });
const pages = { reviews: true, chat: true };

test("offline keeps only the pages its last live session had, and an ended pairing offers nothing", () => {
  // Methods answered before the drop still don't offer anything to do.
  const away = offlineCapabilities(offline("unreachable"), ["history.rerunJob"], pages).capabilities;
  assert.deepEqual(Object.entries(away).filter(([, can]) => can).map(([name]) => name).toSorted(), ["chat", "reviews"]);
  const ended = offlineCapabilities(offline("pairing_ended"), ["history.rerunJob"], pages);
  assert.equal(ended.pages, "forget");
  assert.ok(Object.values(ended.capabilities).every((can) => can === false));
  // Never heard from: nothing.
  assert.ok(Object.values(offlineCapabilities(undefined, undefined, undefined).capabilities).every((can) => can === false));
});
