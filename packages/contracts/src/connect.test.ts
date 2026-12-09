import assert from "node:assert/strict";
import { test } from "node:test";
import * as Schema from "effect/Schema";
import {
  ConnectRequest,
  LinkChallengeRequest,
  LinkedEnvironment,
  LinkedEnvironments,
  LinkProofPayload,
  LinkResponse,
  MintRequestPayload,
  MintResponsePayload,
  NotifyProofPayload,
  RecoveryProofPayload,
  RelayConfig,
  RevokeProofPayload,
  StatusQuery,
} from "./connect.ts";
import { type OrgOwner, ownerOrPersonal, OwnersResponse } from "./connectOwner.ts";

// Machines, the relay and apps update on different schedules, so each side must read the other's
// payloads from one release before and after owners.

const claims = { iss: "https://relay.example.com", aud: "rbx-env:env1", sub: "env1", jti: "j1", iat: 100, exp: 160 };
const org: OrgOwner = { kind: "org", id: "org_1" };
const origin = { localHttpHost: "127.0.0.1", localHttpPort: 4000 };
const descriptor = { environmentId: "env1", label: "example", serverVersion: "0.0.0", protocolVersion: 1 };
const listed = { environmentId: "env1", label: "example", httpBaseUrl: "https://rbx-1.example.com", linkedAt: "2026-12-01T00:00:00Z" };
const mintRequest = { ...claims, sub: "user_1", environmentId: "env1", clientProofKeyThumbprint: "t", cnf: { jkt: "t" }, nonce: "n", scope: ["environment:connect" as const] };
const decodes = <S extends Schema.Top & { readonly DecodingServices: never }>(schema: S, input: unknown) => Schema.decodeUnknownExit(schema)(input)._tag === "Success";
const roundTrips = <S extends Schema.Codec<unknown, unknown, never, never>>(schema: S, value: S["Type"]) =>
  assert.deepEqual(Schema.decodeUnknownSync(schema)(JSON.parse(JSON.stringify(Schema.encodeSync(schema)(value)))), value);

test("payloads from before owners decode, and read as the user's personal owner", () => {
  const recovery = Schema.decodeUnknownSync(RecoveryProofPayload)({ ...claims, environmentId: "env1", cloudUserId: "user_1", tunnelId: null, origin });
  const notify = Schema.decodeUnknownSync(NotifyProofPayload)({ ...claims, environmentId: "env1", cloudUserId: "user_1", alert: { kind: "job_failed", title: "example" } });
  const link = Schema.decodeUnknownSync(LinkResponse)({ environmentId: "env1", cloudUserId: "user_1", httpBaseUrl: "https://rbx-1.example.com", tunnelId: "t1", connectorToken: "c", relayIssuer: "https://relay.example.com", relayPublicKey: "k" });
  for (const old of [recovery, notify, link]) assert.deepEqual(ownerOrPersonal(old.owner, old.cloudUserId), { kind: "user", id: "user_1" });

  // A relay older than owners names no role: that asks for reading, as it always did.
  const mint = Schema.decodeUnknownSync(MintRequestPayload)(mintRequest);
  assert.deepEqual([ownerOrPersonal(mint.owner, mint.sub), mint.role], [{ kind: "user", id: "user_1" }, "member"]);

  const environment = Schema.decodeUnknownSync(LinkedEnvironment)(listed);
  assert.deepEqual([environment.owner, environment.role], [undefined, undefined]);
  assert.equal(Schema.decodeUnknownSync(MintResponsePayload)({ ...claims, environmentId: "env1", clientProofKeyThumbprint: "t", requestNonce: "n", credential: "c" }).role, undefined);
});

test("payloads naming an organization round-trip", () => {
  roundTrips(RecoveryProofPayload, { ...claims, environmentId: "env1", cloudUserId: "org_1", owner: org, tunnelId: "t1", origin });
  roundTrips(NotifyProofPayload, { ...claims, environmentId: "env1", cloudUserId: "org_1", owner: org, alert: { kind: "job_failed", title: "example" } });
  roundTrips(LinkResponse, { environmentId: "env1", cloudUserId: "org_1", owner: org, linkedBy: "user_1", httpBaseUrl: "https://rbx-1.example.com", tunnelId: "t1", connectorToken: "c", relayIssuer: "https://relay.example.com", relayPublicKey: "k" });
  roundTrips(MintRequestPayload, { ...mintRequest, owner: org, role: "admin" });
  roundTrips(MintResponsePayload, { ...claims, environmentId: "env1", clientProofKeyThumbprint: "t", requestNonce: "n", credential: "c", memberId: "user_1", owner: org, role: "admin", scopes: ["history:read", "reviews:configure"] });
  roundTrips(LinkedEnvironment, { ...listed, owner: org, role: "member" });
  roundTrips(ConnectRequest, { clientProofKeyThumbprint: "t", owner: org });
  roundTrips(StatusQuery, { org: "org_1" });
  roundTrips(RevokeProofPayload, { ...claims, sub: "user_1", environmentId: "env1", owner: org, changedAt: 90 });
  roundTrips(OwnersResponse, { userId: "user_1", owners: [{ owner: { kind: "user", id: "user_1" }, name: "Personal", role: "admin" }, { owner: org, name: "example", role: "member" }] });
});

test("a request can name only an organization, so no one can ask for another person's own link", () => {
  const someone = { kind: "user", id: "user_2" };
  assert.equal(decodes(LinkChallengeRequest, { owner: someone }), false);
  assert.equal(decodes(ConnectRequest, { clientProofKeyThumbprint: "t", owner: someone }), false);
  assert.equal(decodes(MintRequestPayload, { ...mintRequest, owner: someone }), false);
  assert.equal(decodes(StatusQuery, { org: "user_2" }), false);
  const proof = { ...claims, challenge: "ch", environmentId: "env1", environmentPublicKey: "k", descriptor, origin };
  assert.ok(decodes(LinkProofPayload, { ...proof, owner: org }));
  assert.equal(decodes(LinkProofPayload, { ...proof, owner: someone }), false);
});

test("ids are Clerk's and nothing else, and names are bounded", () => {
  for (const id of ["org_1\n", "org_1\u0000", "org_a:b", "org_", "user_1", `org_${"a".repeat(65)}`]) assert.equal(decodes(ConnectRequest, { clientProofKeyThumbprint: "t", owner: { kind: "org", id } }), false, id);
  assert.equal(decodes(LinkResponse, { environmentId: "env1", cloudUserId: "org_1", owner: org, linkedBy: "user_1\n", httpBaseUrl: "h", tunnelId: "t1", connectorToken: "c", relayIssuer: "i", relayPublicKey: "k" }), false);
  assert.equal(decodes(OwnersResponse, { userId: "someone", owners: [] }), false);
  // A name too long is left out of the list, like any item this build can't read.
  const owners = Schema.decodeUnknownSync(OwnersResponse)({ userId: "user_1", owners: [{ owner: org, name: "x".repeat(129), role: "member" }] });
  assert.deepEqual(owners.owners, []);
});

test("what a machine or relay acts on refuses an owner kind or role it doesn't know, or a cloudUserId that isn't the owner's", () => {
  assert.equal(decodes(MintRequestPayload, { ...mintRequest, owner: org, role: "owner" }), false);
  assert.equal(decodes(MintRequestPayload, { ...mintRequest, owner: { kind: "team", id: "team_1" } }), false);
  assert.equal(decodes(RecoveryProofPayload, { ...claims, environmentId: "env1", cloudUserId: "team_1", owner: { kind: "team", id: "team_1" }, tunnelId: null, origin }), false);
  // A machine can't name one owner to a relay that reads `cloudUserId` and another to one that reads `owner`.
  assert.equal(decodes(RecoveryProofPayload, { ...claims, environmentId: "env1", cloudUserId: "user_1", owner: org, tunnelId: null, origin }), false);
  assert.equal(decodes(NotifyProofPayload, { ...claims, environmentId: "env1", cloudUserId: "user_1", owner: org, alert: { kind: "job_failed", title: "example" } }), false);
});

test("a revoke can't reach past the change it was sent for", () => {
  const revoke = { ...claims, sub: "user_1", environmentId: "env1", owner: org };
  assert.ok(decodes(RevokeProofPayload, { ...revoke, changedAt: claims.iat }));
  assert.equal(decodes(RevokeProofPayload, { ...revoke, changedAt: claims.iat + 1 }), false);
  assert.equal(decodes(RevokeProofPayload, revoke), false);
});

test("lists the apps only show leave out an item this build can't read, and keep the rest", () => {
  const environments = Schema.decodeUnknownSync(LinkedEnvironments)([
    { ...listed, environmentId: "env1", owner: { kind: "team", id: "team_1" }, role: "member" },
    { ...listed, environmentId: "env2", owner: org, role: "owner" },
    { ...listed, environmentId: "env3", owner: org, role: "member" },
    listed,
  ]);
  assert.deepEqual(environments, [{ ...listed, environmentId: "env3", owner: org, role: "member" }, listed]);
  const owners = Schema.decodeUnknownSync(OwnersResponse)({
    userId: "user_1",
    owners: [
      { owner: { kind: "user", id: "user_1" }, name: "Personal", role: "admin" },
      { owner: { kind: "team", id: "team_1" }, name: "example", role: "member" },
      { owner: org, name: "example", role: "billing" },
    ],
  });
  assert.deepEqual(owners.owners, [{ owner: { kind: "user", id: "user_1" }, name: "Personal", role: "admin" }]);
});

test("a relay and a server one release older still read what new senders send", () => {
  // The shapes as they were before owners, which ignore keys they don't know.
  const Registered = { iss: Schema.String, aud: Schema.String, sub: Schema.String, jti: Schema.String, iat: Schema.Number, exp: Schema.Number };
  const before = {
    recovery: Schema.Struct({ ...Registered, environmentId: Schema.String, cloudUserId: Schema.String, tunnelId: Schema.NullOr(Schema.String), origin: Schema.Struct({ localHttpHost: Schema.String, localHttpPort: Schema.Int }) }),
    mint: Schema.Struct({ ...Registered, environmentId: Schema.String, clientProofKeyThumbprint: Schema.String, cnf: Schema.Struct({ jkt: Schema.String }), nonce: Schema.String, scope: Schema.Array(Schema.Literal("environment:connect")) }),
    link: Schema.Struct({ environmentId: Schema.String, cloudUserId: Schema.String, httpBaseUrl: Schema.String, tunnelId: Schema.String, connectorToken: Schema.String, relayIssuer: Schema.String, relayPublicKey: Schema.String }),
    connect: Schema.Struct({ clientProofKeyThumbprint: Schema.String }),
  };
  const sent = {
    recovery: Schema.encodeSync(RecoveryProofPayload)({ ...claims, environmentId: "env1", cloudUserId: "org_1", owner: org, tunnelId: null, origin }),
    mint: Schema.encodeSync(MintRequestPayload)({ ...mintRequest, owner: org, role: "admin" }),
    link: Schema.encodeSync(LinkResponse)({ environmentId: "env1", cloudUserId: "org_1", owner: org, linkedBy: "user_1", httpBaseUrl: "https://rbx-1.example.com", tunnelId: "t1", connectorToken: "c", relayIssuer: "https://relay.example.com", relayPublicKey: "k" }),
    connect: Schema.encodeSync(ConnectRequest)({ clientProofKeyThumbprint: "t", owner: org }),
  };
  assert.equal(Schema.decodeUnknownSync(before.recovery)(sent.recovery).cloudUserId, "org_1");
  // An older server then compares `sub` with its linked user, so a member's request for an organization fails closed.
  assert.equal(Schema.decodeUnknownSync(before.mint)(sent.mint).sub, "user_1");
  assert.equal(Schema.decodeUnknownSync(before.link)(sent.link).cloudUserId, "org_1");
  assert.equal(Schema.decodeUnknownSync(before.connect)(sent.connect).clientProofKeyThumbprint, "t");
});

test("a relay's plan page is an https URL with no username or password, which could disguise its host", () => {
  const config = { relayIssuer: "https://relay.example.com", clerkFrontendApi: "clerk.example.com", cliClientId: "cli", desktopClientId: "desktop" };
  assert.ok(decodes(RelayConfig, { ...config, plansUrl: "https://example.com/plans?from=relay#top" }));
  for (const plansUrl of ["http://example.com/plans", "https://user@example.com/plans", "https://user:pass@example.com", "https://example.com@evil.example.net/"]) {
    assert.ok(!decodes(RelayConfig, { ...config, plansUrl }), plansUrl);
  }
});
