import assert from "node:assert/strict";
import { access, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { issueTicket, pairWithCode } from "@runnerbox/client-runtime";
import { createProof, createProofKey } from "@runnerbox/connect/dpop";
import * as Effect from "effect/Effect";
import { asAnotherProcess, fakeLinkRelay, reason, unlinkedServer } from "../testing/linkRelay.ts";

// What `serve` does when the link changes under it: another process unlinks or links again, or
// the relay answers that it removed the link. Each test holds a live Connect socket through the
// tunnel and watches what happens to it.

type Machine = Awaited<ReturnType<typeof unlinkedServer>>;

// A member's Connect session through the tunnel for the link made at `linkedAt`, as a mint leaves it.
async function connectSession(machine: Machine, linkedAt: string) {
  const { server } = machine;
  const key = await createProofKey();
  const prove = (request: { method: string; url: string }) => createProof(key, request);
  const { code } = await Effect.runPromise(server.auth.createPairingCode(["history:read", "runners:read"], { proofKeyThumbprint: key.thumbprint, connect: { ownerId: "user_admin", memberId: "user_admin", role: "member", grantedAt: 0, linkedAt } }));
  const { token } = await Effect.runPromise(pairWithCode(server.tunnelBaseUrl, code, "connect", prove));
  const ticket = async () => (await Effect.runPromise(issueTicket(server.tunnelBaseUrl, token, prove))).ticket;
  return { ticket, socketUrl: (ticket: string) => `${server.tunnelBaseUrl.replace("http", "ws")}/ws?ticket=${ticket}` };
}

const open = (url: string) =>
  new Promise<WebSocket | null>((resolve) => {
    const socket = new WebSocket(url);
    socket.onopen = () => resolve(socket);
    socket.onerror = () => resolve(null);
  });

// Whether `socket` closes within `ms`.
const closesWithin = (socket: WebSocket, ms: number) =>
  new Promise<boolean>((resolve) => {
    if (socket.readyState === WebSocket.CLOSED) return resolve(true);
    const timer = setTimeout(() => resolve(false), ms);
    socket.addEventListener("close", () => (clearTimeout(timer), resolve(true)));
  });

const linkedMachine = async (relay: Awaited<ReturnType<typeof fakeLinkRelay>>) => {
  const machine = await unlinkedServer(relay);
  assert.equal(await machine.link(relay.url), "ok");
  const linkedAt = (await machine.state())?.linkedAt ?? "";
  return { machine, linkedAt };
};

test("unlinking from another process closes serve's live Connect socket", async () => {
  const relay = await fakeLinkRelay(() => ({ cloudUserId: "user_admin" }));
  const { machine, linkedAt } = await linkedMachine(relay);
  try {
    const session = await connectSession(machine, linkedAt);
    const socket = await open(session.socketUrl(await session.ticket()));
    assert.ok(socket, "the socket opens while linked");

    await asAnotherProcess(machine.server.stateDir, (link) => link.unlink);
    assert.equal(await closesWithin(socket, 8_000), true);
  } finally {
    await Promise.all([machine.server.close(), relay.close()]);
  }
});

test("a ticket issued before another process replaced the link opens no socket, and serve ends its session", async () => {
  const relay = await fakeLinkRelay(() => ({ cloudUserId: "user_admin" }));
  const { machine, linkedAt } = await linkedMachine(relay);
  try {
    const session = await connectSession(machine, linkedAt);
    const live = await open(session.socketUrl(await session.ticket()));
    assert.ok(live);
    const ticket = await session.ticket();

    // The link as `link` leaves it, but with this session still in the file, as a mint in `serve`
    // that raced it would.
    const path = join(machine.server.stateDir, ".server", "connect.json");
    const stored = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
    await writeFile(path, JSON.stringify({ ...stored, linkedAt: "2026-12-03T00:00:00.000Z" }), { mode: 0o600 });

    assert.equal(await open(session.socketUrl(ticket)), null);
    assert.equal(await closesWithin(live, 8_000), true);
  } finally {
    await Promise.all([machine.server.close(), relay.close()]);
  }
});

test("a relay that answers it removed the link ends it here, closes Connect sockets, keeps the files, and asks the relay nothing more until unlink", async () => {
  const relay = await fakeLinkRelay(() => ({ cloudUserId: "user_admin" }));
  const { machine, linkedAt } = await linkedMachine(relay);
  const { cloudLink, stateDir } = machine.server;
  const files = ["connect.json", "connect-policy.json"].map((name) => join(stateDir, ".server", name));
  try {
    const session = await connectSession(machine, linkedAt);
    const socket = await open(session.socketUrl(await session.ticket()));
    assert.ok(socket);

    // An outage, or a refusal that doesn't say the link is gone, keeps the link.
    relay.answer("/v1/recovery/register", { status: 503, body: { error: "unavailable" } });
    assert.match(reason(await Effect.runPromise(Effect.exit(cloudLink.registerRecovery))), /CloudLinkError/);
    relay.answer("/v1/recovery/register", { status: 403, body: { error: "recovery_proof_invalid" } });
    assert.match(reason(await Effect.runPromise(Effect.exit(cloudLink.registerRecovery))), /CloudLinkError/);
    assert.equal((await machine.state())?.linkedAt, linkedAt);

    relay.answer("/v1/recovery/register", { status: 410, body: { error: "link_removed", unlinkedAt: "2026-12-02T00:00:00.000Z" } });
    assert.match(reason(await Effect.runPromise(Effect.exit(cloudLink.registerRecovery))), /NotLinked/);
    assert.equal(await closesWithin(socket, 2_000), true);
    assert.equal(await machine.state(), null);
    const ended = await Effect.runPromise(cloudLink.ended);
    assert.deepEqual([ended?.link.linkedAt, ended?.unlinkedAt], [linkedAt, "2026-12-02T00:00:00.000Z"]);
    assert.equal((await Effect.runPromise(cloudLink.policy)).unlinkedByRelayAt, "2026-12-02T00:00:00.000Z");
    await Promise.all(files.map((file) => access(file)));

    // Nothing signed goes to the relay again, and the tunnel refuses mints.
    const asked = relay.seen.length;
    assert.match(reason(await Effect.runPromise(Effect.exit(cloudLink.registerRecovery))), /NotLinked/);
    assert.match(reason(await Effect.runPromise(Effect.exit(cloudLink.notify({ kind: "example", title: "example" })))), /NotLinked/);
    const mint = await fetch(`${machine.server.tunnelBaseUrl}/api/connect/mint`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ proof: "x" }) });
    assert.deepEqual(await mint.json(), { error: "not_linked" });

    // Unlinking still tells the relay, since anything answering for it could have said the link was
    // gone, but clears what was kept whatever it answers. The machine can then link again.
    relay.answer("/v1/unlink", { status: 410, body: { error: "link_removed", unlinkedAt: "2026-12-02T00:00:00.000Z" } });
    await Effect.runPromise(cloudLink.unlink);
    assert.deepEqual(relay.seen.slice(asked).map((request) => request.path), ["/v1/unlink"]);
    await assert.rejects(access(files[0]!));
    assert.equal(await Effect.runPromise(cloudLink.ended), null);
    assert.equal(await machine.link(relay.url), "ok");

    // A removal time that isn't a plain timestamp, such as one carrying terminal escapes, isn't kept.
    relay.answer("/v1/recovery/register", { status: 410, body: { error: "link_removed", unlinkedAt: "\u001b]0;title\u00072026-12-02T00:00:00.000Z" } });
    assert.match(reason(await Effect.runPromise(Effect.exit(cloudLink.registerRecovery))), /NotLinked/);
    const learned = await Effect.runPromise(cloudLink.ended);
    assert.equal(learned?.unlinkedAt, learned?.learnedAt);
  } finally {
    await Promise.all([machine.server.close(), relay.close()]);
  }
});

test("without the relay's word on who signed in, a personal link is kept for a user's ID and undone for an organization's", async () => {
  const asOrg = await fakeLinkRelay(() => ({ cloudUserId: "org_example" }));
  const honest = await fakeLinkRelay(() => ({ cloudUserId: "user_someone" }));
  const machine = await unlinkedServer(asOrg, honest);
  try {
    assert.match(await machine.link(asOrg.url, { userId: null }), /another owner than the one asked for/);
    assert.equal(await machine.link(honest.url, { userId: null }), "ok");
    assert.deepEqual((await machine.state())?.owner, { kind: "user", id: "user_someone" });
  } finally {
    await Promise.all([machine.server.close(), asOrg.close(), honest.close()]);
  }
});
