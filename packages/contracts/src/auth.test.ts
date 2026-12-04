import assert from "node:assert/strict";
import { test } from "node:test";
import * as Schema from "effect/Schema";
import { AuthorizationError, PairingCode, PairResponse, SessionSummary } from "./auth.ts";

// What a build sees of a scope added after it: the answer still reads, without the scope.
test("a scope list naming a scope this build doesn't know still reads, without that scope", () => {
  const scopes = ["history:read", "future:scope", "runners:read"];
  assert.deepEqual(Schema.decodeUnknownSync(PairResponse)({ environmentId: "env1", token: "rbx_1", scopes }).scopes, ["history:read", "runners:read"]);
  assert.deepEqual(Schema.decodeUnknownSync(SessionSummary)({ id: "s1", label: "example", audience: "client", scopes, createdAt: "2026-12-01T00:00:00Z", lastSeenAt: null, current: true }).scopes, ["history:read", "runners:read"]);
  assert.deepEqual(Schema.decodeUnknownSync(PairingCode)({ code: "ABCD", scopes, expiresAt: "2026-12-01T00:15:00Z" }).scopes, ["history:read", "runners:read"]);
  assert.equal(Schema.decodeUnknownSync(AuthorizationError)({ _tag: "AuthorizationError", requiredScope: "future:scope" }).message, "This session is missing the future:scope scope.");
});
