import assert from "node:assert/strict";
import { test } from "node:test";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { LinkRemovedAnswer } from "./connect.ts";
import { OwnersResponse } from "./connectOwner.ts";

test("an organization's name loses what a terminal would act on, and one too long is left out", () => {
  const owner = (id: string, name: string) => ({ owner: { kind: "org", id }, name, role: "admin" });
  const read = Schema.decodeUnknownSync(OwnersResponse)({
    userId: "user_example",
    owners: [owner("org_one", "Example\u001b[2J\u009b31m ‮Inc\r\n"), owner("org_two", "x".repeat(129))],
  });
  assert.deepEqual(read.owners.map((choice) => choice.name), ["Example[2J31m Inc"]);
});

test("a removal's time is an ISO timestamp, nothing else", () => {
  const read = Schema.decodeUnknownOption(LinkRemovedAnswer);
  assert.equal(Option.isSome(read({ error: "link_removed", unlinkedAt: "2026-12-02T00:00:00.000Z" })), true);
  assert.equal(Option.isSome(read({ error: "link_removed", unlinkedAt: "\u001b]0;title\u00072026-12-02T00:00:00.000Z" })), false);
});
