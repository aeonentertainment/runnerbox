import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { after, before, test } from "node:test";
import { DESCRIPTOR_PATH } from "@runnerbox/contracts";
import { issueTicket } from "@runnerbox/client-runtime";
import { createProof, createProofKey, type ProofKey } from "@runnerbox/connect/dpop";
import * as Effect from "effect/Effect";
import { writeTestLink } from "../testing/connectGrant.ts";
import { startTestServer } from "../testing/testServer.ts";

// Pairing by code from a web page. Whatever address reached this listener, the page's Origin
// decides: one from another machine must prove a key and gets a session bound to it, one served
// from this machine or a request with no Origin pairs as before.

let server: Awaited<ReturnType<typeof startTestServer>>;
before(async () => {
  server = await startTestServer({ fixtures: false });
});
after(() => server.close());

const FULL = ["history:read", "runners:read", "access:write"] as const;

const pair = async (code: string, options: { origin?: string; key?: ProofKey } = {}) => {
  const url = `${server.baseUrl}/api/auth/pair`;
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(options.origin === undefined ? {} : { origin: options.origin }),
      ...(options.key === undefined ? {} : { dpop: await createProof(options.key, { method: "POST", url }) }),
    },
    body: JSON.stringify({ code, label: "browser" }),
  });
  return { status: response.status, body: (await response.json()) as { error?: string; token?: string; scopes?: string[]; proofBound?: boolean } };
};

const ticketReason = (token: string, key?: ProofKey, base = server.baseUrl) =>
  Effect.runPromise(
    Effect.flip(issueTicket(base, token, key === undefined ? undefined : (request) => createProof(key, request))).pipe(
      Effect.map((error) => error.reason),
      Effect.orElseSucceed(() => "ok"),
    ),
  );

test("the descriptor says this server binds a page's pairing to its key", async () => {
  const descriptor = (await fetch(`${server.baseUrl}${DESCRIPTOR_PATH}`).then((response) => response.json())) as { pairsKeyBound?: boolean };
  assert.equal(descriptor.pairsKeyBound, true);
});

test("a page on another origin must prove a key, and its session works only with that key, never through the tunnel", async () => {
  const { code } = await server.createPairingCode([...FULL]);
  const refused = await pair(code, { origin: "https://app.example.com" });
  assert.deepEqual(refused, { status: 400, body: { error: "proof_required" } });

  // The refusal left the code unspent.
  const key = await createProofKey();
  const paired = await pair(code, { origin: "https://app.example.com", key });
  assert.equal(paired.status, 200);
  assert.equal(paired.body.proofBound, true);
  assert.deepEqual(paired.body.scopes, [...FULL, "threads:operate", "threads:reproduce", "changes:approve", "reviews:configure"]);
  const token = paired.body.token!;
  assert.equal(await ticketReason(token), "unauthorized", "the token without the key gets nothing");
  assert.equal(await ticketReason(token, await createProofKey()), "unauthorized", "nor with another key");
  assert.equal(await ticketReason(token, key), "ok");

  const listed = await Effect.runPromise(server.auth.list(""));
  assert.equal(listed.find((entry) => entry.label === "browser")?.origin, "https://app.example.com");

  const link = await writeTestLink(server.stateDir);
  try {
    assert.equal(await ticketReason(token, key, server.tunnelBaseUrl), "unauthorized", "it isn't a Connect session");
    await Effect.runPromise(server.auth.endConnect());
    assert.equal(await ticketReason(token, key), "ok", "and the link's changes don't end it");
  } finally {
    await rm(link, { force: true });
  }
});

test("a sandboxed frame, an extension, blob: and data: count as web pages, and a refusal leaves the code unspent", async () => {
  const { code } = await server.createPairingCode([...FULL]);
  for (const origin of ["null", "chrome-extension://abcdefghijklmnop", "moz-extension://0b6c1d3e-0000-4000-8000-000000000000", "safari-web-extension://example", "blob:https://example.com/1", "data:text/html,x"]) {
    assert.deepEqual(await pair(code, { origin }), { status: 400, body: { error: "proof_required" } }, origin);
  }
  assert.equal((await pair(code)).status, 200);
});

test("the access list shows a page's origin in full, or unknown when it's longer than any real origin, never cut", async () => {
  const host = `app.example.com.${"a".repeat(60)}.${"b".repeat(60)}.${"c".repeat(60)}.example.net`;
  const longer = `https://${host}.${"d".repeat(60)}`;
  for (const [origin, shown] of [[`https://${host}`, `https://${host}`], [longer, "unknown"], ["chrome-extension://abcdefghijklmnop", "chrome-extension://abcdefghijklmnop"]] as const) {
    const { code } = await server.createPairingCode(["history:read"]);
    const paired = await pair(code, { origin, key: await createProofKey() });
    assert.equal(paired.status, 200, origin);
    const listed = await Effect.runPromise(server.auth.list(""));
    assert.equal(listed.at(-1)?.origin, shown);
  }
});

test("the CLI, the desktop app's own scheme and a page served from this machine pair as before", async () => {
  for (const origin of [undefined, "runnerbox://app", "http://localhost:5173", "http://127.0.0.1:5173", "http://[::1]:5173"]) {
    const { code } = await server.createPairingCode([...FULL]);
    const paired = await pair(code, origin === undefined ? {} : { origin });
    assert.equal(paired.status, 200, String(origin));
    assert.equal(paired.body.proofBound, false, String(origin));
    assert.equal(await ticketReason(paired.body.token!), "ok", String(origin));
  }
});
