import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { ORGANIZATIONS_HEADER, ownerOrPersonal } from "@runnerbox/contracts";
import { RelayError, refusalCode, relayClient } from "./relayClient.ts";

type Seen = { method: string; url: string; body: unknown };

// A stand-in relay: it records each request and answers from `replies`, by method and path, with
// `status` and `headers`.
async function fakeRelay(replies: Record<string, unknown>, status = 200, headers: Record<string, string> = {}) {
  const seen: Seen[] = [];
  const server = createServer(async (request, response) => {
    let text = "";
    for await (const chunk of request) text += chunk;
    seen.push({ method: request.method ?? "", url: request.url ?? "", body: text === "" ? undefined : JSON.parse(text) });
    const reply = replies[`${request.method} ${new URL(request.url ?? "", "http://relay").pathname}`];
    response.writeHead(reply === undefined ? 404 : status, { "content-type": "application/json", ...headers }).end(JSON.stringify(reply ?? { error: "not_found" }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { relay: relayClient(`http://127.0.0.1:${(server.address() as AddressInfo).port}`), seen, close: () => server.close() };
}

const org = { kind: "org", id: "org_1" } as const;
const listed = { environmentId: "env1", label: "example", httpBaseUrl: "https://rbx-1.example.com", linkedAt: "2026-12-01T00:00:00Z" };
const connected = { environmentId: "env1", httpBaseUrl: "https://rbx-1.example.com", credential: "c", expiresAt: "2026-12-01T00:02:00Z" };

test("a call given an owner names it to the relay, and one given none sends what it did before owners", async () => {
  const { relay, seen, close } = await fakeRelay({
    "POST /v1/link/challenge": { challenge: "ch", expiresAt: "2026-12-01T00:02:00Z" },
    "POST /v1/environments/env1/connect": connected,
    "GET /v1/environments/env1/status": { environmentId: "env1", status: "online", checkedAt: "2026-12-01T00:00:00Z" },
    "POST /v1/environments/env1/unlink": { ok: true },
    "GET /v1/alerts/destinations": { slack: null },
    "POST /v1/alerts/slack/connect": { url: "https://slack.com/oauth/v2/authorize" },
    "DELETE /v1/alerts/slack": { ok: true },
    "GET /v1/link-usage": { owner: org, used: 1, limit: null },
  });
  try {
    await relay.linkChallenge("token");
    await relay.linkChallenge("token", org);
    await relay.connect("token", "env1", "thumb");
    await relay.connect("token", "env1", "thumb", org);
    await relay.status("token", "env1");
    await relay.status("token", "env1", org);
    await relay.removeLink("token", "env1");
    await relay.removeLink("token", "env1", org);
    await relay.alertDestinations("token", org);
    await relay.connectSlack("token", org);
    await relay.disconnectSlack("token", org);
    await relay.disconnectSlack("token");
    await relay.linkUsage("token");
    assert.deepEqual(await relay.linkUsage("token", org), { owner: org, used: 1, limit: null });
    assert.deepEqual(seen, [
      { method: "POST", url: "/v1/link/challenge", body: undefined },
      { method: "POST", url: "/v1/link/challenge", body: { owner: org } },
      { method: "POST", url: "/v1/environments/env1/connect", body: { clientProofKeyThumbprint: "thumb" } },
      { method: "POST", url: "/v1/environments/env1/connect", body: { clientProofKeyThumbprint: "thumb", owner: org } },
      { method: "GET", url: "/v1/environments/env1/status", body: undefined },
      { method: "GET", url: "/v1/environments/env1/status?org=org_1", body: undefined },
      { method: "POST", url: "/v1/environments/env1/unlink", body: {} },
      { method: "POST", url: "/v1/environments/env1/unlink", body: { owner: org } },
      { method: "GET", url: "/v1/alerts/destinations?org=org_1", body: undefined },
      { method: "POST", url: "/v1/alerts/slack/connect?org=org_1", body: undefined },
      { method: "DELETE", url: "/v1/alerts/slack?org=org_1", body: undefined },
      { method: "DELETE", url: "/v1/alerts/slack", body: undefined },
      { method: "GET", url: "/v1/link-usage", body: undefined },
      { method: "GET", url: "/v1/link-usage?org=org_1", body: undefined },
    ]);
  } finally {
    close();
  }
});

test("a relay older than owners still reads: its links are the user's own, and it has no owners to list", async () => {
  const { relay, close } = await fakeRelay({
    "GET /v1/environments": [listed],
    "POST /v1/link": { environmentId: "env1", cloudUserId: "user_1", httpBaseUrl: "https://rbx-1.example.com", tunnelId: "t1", connectorToken: "c", relayIssuer: "https://relay.example.com", relayPublicKey: "k" },
  });
  try {
    assert.deepEqual(await relay.environments("token"), [listed]);
    assert.deepEqual(await relay.linked("token"), { environments: [listed], organizationsUnavailable: false });
    const link = await relay.link("token", "proof");
    assert.deepEqual(ownerOrPersonal(link.owner, link.cloudUserId), { kind: "user", id: "user_1" });
    const refused = await relay.owners("token").catch((error: unknown) => error);
    assert.ok(refused instanceof RelayError && refused.status === 404);
    // No usage to show, rather than an error.
    assert.equal(await relay.linkUsage("token"), null);
  } finally {
    close();
  }
});

test("a relay's owners and organization links are read, leaving out any whose owner or role this client doesn't know", async () => {
  const personal = { owner: { kind: "user", id: "user_1" }, name: "Personal", role: "admin" };
  const member = { owner: org, name: "example", role: "member" };
  const { relay, close } = await fakeRelay({
    "GET /v1/owners": { userId: "user_1", owners: [personal, { ...member, role: "owner" }, member] },
    "GET /v1/environments": [{ ...listed, environmentId: "env0", owner: { kind: "team", id: "team_1" }, role: "member" }, { ...listed, owner: org, role: "member" }],
  });
  try {
    assert.deepEqual(await relay.owners("token"), { userId: "user_1", owners: [personal, member] });
    assert.deepEqual(await relay.environments("token"), [{ ...listed, owner: org, role: "member" }]);
  } finally {
    close();
  }
});

test("a link refused until the relay is ready again says what to do, and any other refusal keeps its code alone", async () => {
  const { relay, close } = await fakeRelay({ "POST /v1/link": { error: "teardown_pending" }, "POST /v1/link/challenge": { error: "not_a_member" } }, 409);
  try {
    const pending = await relay.link("token", "proof").catch((error: unknown) => error);
    assert.ok(pending instanceof RelayError);
    assert.equal(pending.message, "The relay refused the request: teardown_pending (409). This machine's last link is still being removed from Cloudflare. Try again in a few minutes.");
    const other = await relay.linkChallenge("token").catch((error: unknown) => error);
    assert.equal(other instanceof Error && other.message, "The relay refused the request: not_a_member (409).");
  } finally {
    close();
  }
});

test("a refusal code that names an object's own properties gets no hint", () => {
  for (const code of ["constructor", "__proto__", "toString"]) assert.equal(new RelayError(403, code).message, `The relay refused the request: ${code} (403).`);
});

test("a list the relay says lacks the user's organizations reads as such", async () => {
  const { relay, close } = await fakeRelay({ "GET /v1/environments": [listed] }, 200, { [ORGANIZATIONS_HEADER]: "unavailable" });
  try {
    assert.deepEqual(await relay.linked("token"), { environments: [listed], organizationsUnavailable: true });
  } finally {
    close();
  }
});

test("a refusal's code reads from the error, and from its message alone after IPC, hint and all", () => {
  for (const refused of [new RelayError(403, "not_a_member"), new RelayError(409, "teardown_pending"), new RelayError(409, "provisioning_interrupted"), new RelayError(403, "free_link_ceiling_reached")]) {
    assert.equal(refusalCode(refused), refused.code);
    assert.equal(refusalCode(new Error(refused.message)), refused.code);
  }
  assert.equal(refusalCode(new Error("The server didn't answer.")), null);
});

test("the relay's config is refused past 16 KB, and a relay that never finishes answering times out", async () => {
  const { relay, close } = await fakeRelay({ "GET /v1/config": { padding: "x".repeat(17 * 1024) } });
  try {
    await assert.rejects(relay.config(), (error) => error instanceof RelayError && error.code === "answer_too_large");
  } finally {
    close();
  }
  // Headers, then silence.
  const hanging = createServer((_request, response) => response.writeHead(200, { "content-type": "application/json" }).write("{"));
  await new Promise<void>((resolve) => hanging.listen(0, "127.0.0.1", resolve));
  try {
    await assert.rejects(relayClient(`http://127.0.0.1:${(hanging.address() as AddressInfo).port}`).config(50), { name: "TimeoutError" });
  } finally {
    hanging.closeAllConnections();
    hanging.close();
  }
});
