import assert from "node:assert/strict";
import { test } from "node:test";
import * as Schema from "effect/Schema";
import { ConnectRequest, LinkedEnvironment, LinkResponse, MintRequestPayload, MintResponsePayload, NotifyProofPayload, RecoveryProofPayload, RevokeProofPayload } from "./connect.ts";
import { type Owner, OwnerParam, ownerOrPersonal, OwnersResponse } from "./connectOwner.ts";

// Machines, the relay and apps update on different schedules, so each side must read the other's
// payloads from one release before and after owners.

const claims = { iss: "https://relay.example.com", aud: "rbx-env:env1", sub: "env1", jti: "j1", iat: 1, exp: 61 };
const org: Owner = { kind: "org", id: "org_1" };
const origin = { localHttpHost: "127.0.0.1", localHttpPort: 4000 };
const decodes = <S extends Schema.Top & { readonly DecodingServices: never }>(schema: S, input: unknown) => Schema.decodeUnknownExit(schema)(input)._tag === "Success";
const roundTrips = <S extends Schema.Codec<unknown, unknown, never, never>>(schema: S, value: S["Type"]) =>
  assert.deepEqual(Schema.decodeUnknownSync(schema)(JSON.parse(JSON.stringify(Schema.encodeSync(schema)(value)))), value);

test("payloads from before owners decode, and read as the user's personal owner", () => {
  const recovery = Schema.decodeUnknownSync(RecoveryProofPayload)({ ...claims, environmentId: "env1", cloudUserId: "user_1", tunnelId: null, origin });
  const notify = Schema.decodeUnknownSync(NotifyProofPayload)({ ...claims, environmentId: "env1", cloudUserId: "user_1", alert: { kind: "job_failed", title: "example" } });
  const link = Schema.decodeUnknownSync(LinkResponse)({ environmentId: "env1", cloudUserId: "user_1", httpBaseUrl: "https://rbx-1.example.com", tunnelId: "t1", connectorToken: "c", relayIssuer: "https://relay.example.com", relayPublicKey: "k" });
  for (const old of [recovery, notify, link]) assert.deepEqual(ownerOrPersonal(old.owner, old.cloudUserId), { kind: "user", id: "user_1" });

  // A relay older than owners names no role: that asks for reading, as it always did.
  const mint = Schema.decodeUnknownSync(MintRequestPayload)({ ...claims, sub: "user_1", environmentId: "env1", clientProofKeyThumbprint: "t", cnf: { jkt: "t" }, nonce: "n", scope: ["environment:connect"] });
  assert.deepEqual([ownerOrPersonal(mint.owner, mint.sub), mint.role], [{ kind: "user", id: "user_1" }, "member"]);

  const listed = Schema.decodeUnknownSync(LinkedEnvironment)({ environmentId: "env1", label: "example", httpBaseUrl: "https://rbx-1.example.com", linkedAt: "2026-12-01T00:00:00Z" });
  assert.deepEqual([listed.owner, listed.role], [undefined, undefined]);
  assert.equal(Schema.decodeUnknownSync(MintResponsePayload)({ ...claims, environmentId: "env1", clientProofKeyThumbprint: "t", requestNonce: "n", credential: "c" }).role, undefined);
});

test("payloads naming an organization round-trip", () => {
  roundTrips(RecoveryProofPayload, { ...claims, environmentId: "env1", cloudUserId: "org_1", owner: org, tunnelId: "t1", origin });
  roundTrips(NotifyProofPayload, { ...claims, environmentId: "env1", cloudUserId: "org_1", owner: org, alert: { kind: "job_failed", title: "example" } });
  roundTrips(LinkResponse, { environmentId: "env1", cloudUserId: "org_1", owner: org, linkedBy: "user_1", httpBaseUrl: "https://rbx-1.example.com", tunnelId: "t1", connectorToken: "c", relayIssuer: "https://relay.example.com", relayPublicKey: "k" });
  roundTrips(MintRequestPayload, { ...claims, sub: "user_1", environmentId: "env1", clientProofKeyThumbprint: "t", cnf: { jkt: "t" }, nonce: "n", scope: ["environment:connect"], owner: org, role: "admin" });
  roundTrips(MintResponsePayload, { ...claims, environmentId: "env1", clientProofKeyThumbprint: "t", requestNonce: "n", credential: "c", memberId: "user_1", owner: org, role: "admin", scopes: ["history:read", "reviews:configure"] });
  roundTrips(LinkedEnvironment, { environmentId: "env1", label: "example", httpBaseUrl: "https://rbx-1.example.com", linkedAt: "2026-12-01T00:00:00Z", owner: org, role: "member" });
  roundTrips(ConnectRequest, { clientProofKeyThumbprint: "t", owner: org });
  roundTrips(RevokeProofPayload, { ...claims, sub: "user_1", environmentId: "env1", owner: org });
  roundTrips(OwnersResponse, { userId: "user_1", owners: [{ kind: "user", id: "user_1", name: "Personal", role: "admin" }, { ...org, name: "example", role: "member" }] });
  assert.equal(Schema.encodeSync(OwnerParam)(org), "org:org_1");
  assert.deepEqual(Schema.decodeUnknownSync(OwnerParam)("user:user_1"), { kind: "user", id: "user_1" });
});

test("an unknown owner kind or role is refused, and so is a cloudUserId that isn't the owner's", () => {
  const listed = { environmentId: "env1", label: "example", httpBaseUrl: "https://rbx-1.example.com", linkedAt: "2026-12-01T00:00:00Z" };
  assert.equal(decodes(LinkedEnvironment, { ...listed, owner: { kind: "team", id: "team_1" } }), false);
  assert.equal(decodes(LinkedEnvironment, { ...listed, owner: org, role: "owner" }), false);
  const mint = { ...claims, environmentId: "env1", clientProofKeyThumbprint: "t", cnf: { jkt: "t" }, nonce: "n", scope: ["environment:connect"], owner: org };
  assert.equal(decodes(MintRequestPayload, { ...mint, role: "owner" }), false);
  assert.equal(decodes(OwnersResponse, { userId: "user_1", owners: [{ ...org, name: "example", role: "billing" }] }), false);
  for (const param of ["team:x", "org:", ":org_1", "org_1"]) assert.equal(decodes(OwnerParam, param), false, param);
  // A machine can't name one owner to a relay that reads `cloudUserId` and another to one that reads `owner`.
  assert.equal(decodes(RecoveryProofPayload, { ...claims, environmentId: "env1", cloudUserId: "user_1", owner: org, tunnelId: null, origin }), false);
  assert.equal(decodes(NotifyProofPayload, { ...claims, environmentId: "env1", cloudUserId: "user_1", owner: org, alert: { kind: "job_failed", title: "example" } }), false);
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
    mint: Schema.encodeSync(MintRequestPayload)({ ...claims, sub: "user_1", environmentId: "env1", clientProofKeyThumbprint: "t", cnf: { jkt: "t" }, nonce: "n", scope: ["environment:connect"], owner: org, role: "admin" }),
    link: Schema.encodeSync(LinkResponse)({ environmentId: "env1", cloudUserId: "org_1", owner: org, linkedBy: "user_1", httpBaseUrl: "https://rbx-1.example.com", tunnelId: "t1", connectorToken: "c", relayIssuer: "https://relay.example.com", relayPublicKey: "k" }),
    connect: Schema.encodeSync(ConnectRequest)({ clientProofKeyThumbprint: "t", owner: org }),
  };
  assert.equal(Schema.decodeUnknownSync(before.recovery)(sent.recovery).cloudUserId, "org_1");
  // An older server then compares `sub` with its linked user, so a member's request for an organization fails closed.
  assert.equal(Schema.decodeUnknownSync(before.mint)(sent.mint).sub, "user_1");
  assert.equal(Schema.decodeUnknownSync(before.link)(sent.link).cloudUserId, "org_1");
  assert.equal(Schema.decodeUnknownSync(before.connect)(sent.connect).clientProofKeyThumbprint, "t");
});
