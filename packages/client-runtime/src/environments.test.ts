import assert from "node:assert/strict";
import { test } from "node:test";
import * as Schema from "effect/Schema";
import { readSavedEnvironments } from "./environments.ts";
import { orderedRoutes } from "./routeOrder.ts";

test("environments saved with one route keep working after routes became a list", () => {
  const legacy = { environmentId: "env-1", label: "example", route: { kind: "direct", url: "http://127.0.0.1:4517" }, token: "rbx_x", scopes: ["history:read"], pairedAt: "2026-01-01T00:00:00.000Z" };
  const current = { ...legacy, environmentId: "env-2", route: undefined, routes: [{ kind: "connect", relayUrl: "https://relay.example.com" }], token: null };
  assert.deepEqual(
    readSavedEnvironments([legacy, current, { garbage: true }]).map((saved) => [saved.environmentId, saved.routes.map((route) => route.kind)]),
    [
      ["env-1", ["direct"]],
      ["env-2", ["connect"]],
    ],
  );
});

test("an environment saved by a newer app, with a scope this one doesn't know, still loads", () => {
  const saved = { environmentId: "env-1", label: "example", routes: [{ kind: "direct", url: "http://127.0.0.1:4517" }], token: "rbx_x", scopes: ["history:read", "future:scope"], pairedAt: "2026-01-01T00:00:00.000Z" };
  assert.deepEqual(readSavedEnvironments([saved]).map((environment) => environment.scopes), [["history:read"]]);
});

test("a route whose role a later build added reads with no role, is tried last, and the environment stays", () => {
  const later = { kind: "connect", relayUrl: "https://relay.example.com", owner: { kind: "org", id: "org_example" } } as const;
  const member = { ...later, owner: { kind: "org", id: "org_other" }, role: "member" } as const;
  const saved = { environmentId: "env-1", label: "example", routes: [{ ...later, role: "owner" }, member], token: null, scopes: ["history:read"], pairedAt: "2026-01-01T00:00:00.000Z" };
  assert.deepEqual(orderedRoutes(readSavedEnvironments([saved])[0]?.routes ?? []), [member, later]);
});

// The release before organizations, v0.2.0-nightly.20261203.47, as it decoded a saved environment:
// its own route kinds, and only the scopes it knew, strictly.
const ReleasedRoute = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("direct"), url: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("ssh"), host: Schema.String, sshPort: Schema.NullOr(Schema.Int), remotePort: Schema.Int, serverCommand: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("connect"), relayUrl: Schema.String }),
]);
const ReleasedScope = Schema.Literals(["history:read", "runners:read", "access:write", "threads:operate", "threads:reproduce", "changes:approve"]);
const releasedRead = Schema.decodeUnknownOption(
  Schema.Struct({ environmentId: Schema.String, label: Schema.String, routes: Schema.Array(ReleasedRoute), token: Schema.NullOr(Schema.String), scopes: Schema.Array(ReleasedScope), pairedAt: Schema.String, serverPublicKey: Schema.optional(Schema.String) }),
);

test("the release before organizations reads an organization's route as the person's own, where a new route kind would cost it the whole environment", () => {
  const direct = { kind: "direct", url: "http://127.0.0.1:4517" } as const;
  const organization = { kind: "connect", relayUrl: "https://relay.example.com", owner: { kind: "org", id: "org_example" }, role: "admin" } as const;
  const saved = { environmentId: "env-1", label: "example", routes: [direct, organization], token: "rbx_x", scopes: ["history:read"], pairedAt: "2026-01-01T00:00:00.000Z" };
  // As this release writes the file, and reads it back.
  const [written] = JSON.parse(JSON.stringify([saved]));
  assert.deepEqual(readSavedEnvironments([written])[0]?.routes, [direct, organization]);
  // The older release keeps the environment, with the organization gone from the route.
  const older = releasedRead(written);
  assert.deepEqual(older._tag === "Some" ? older.value.routes : null, [direct, { kind: "connect", relayUrl: "https://relay.example.com" }]);
  assert.equal(releasedRead({ ...saved, routes: [direct, { ...organization, kind: "connect-org" }] })._tag, "None");
  // Apart from organizations: a pairing that holds `reviews:configure`, a scope added after that
  // release (#246), costs it the whole environment too.
  assert.equal(releasedRead({ ...saved, routes: [direct], scopes: ["history:read", "reviews:configure"] })._tag, "None");
});
