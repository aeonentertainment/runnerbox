import assert from "node:assert/strict";
import { test } from "node:test";
import { ConnectionError, sshRefusalMessage } from "@runnerbox/client-runtime";
import { pairingFailure, pointToFound } from "./pairingFailure.ts";
import type { PairTarget } from "./pairTarget.ts";

const thisMachine: PairTarget = { kind: "direct", address: "http://127.0.0.1:4517", host: "this machine", code: "ABCDE-FGHJK-LMNPQ-RSTUV", by: "this-machine" };
const overSsh: PairTarget = { kind: "ssh", route: { kind: "ssh", host: "example.invalid", sshPort: null, remotePort: 4517, serverCommand: "runnerbox" }, name: "example.invalid", code: null };

test("on this machine, no runnerbox server answering and a failure after the server was found each say what's true", () => {
  // A page can't tell nothing listening from another service that sends no CORS headers.
  const refused = new ConnectionError({ reason: "unreachable", cause: new TypeError("Failed to fetch") });
  const httpError = new ConnectionError({ reason: "unreachable", cause: new Error("HTTP 500") });
  const none = "No runnerbox server answers on this machine at port 4517. Start runnerbox serve, then try again.";
  assert.equal(pairingFailure(thisMachine, [], refused).message, none);
  assert.equal(pairingFailure(thisMachine, [], httpError).message, none);
  assert.equal(pairingFailure(thisMachine, [{ step: "found", serverVersion: "1.0.0" }], refused).message, "The server didn't answer.");
  assert.equal(pairingFailure(thisMachine, [{ step: "found", serverVersion: "1.0.0" }], new ConnectionError({ reason: "pairing_rejected" })).message, "That pairing code is wrong, used or expired.");
});

test("over SSH, a failure before a code came back says so, with the app's own line under it", () => {
  assert.deepEqual(pairingFailure(overSsh, [], new Error("The server's pair command printed no pairing code.")), {
    message: "Couldn't get a pairing code from example.invalid over SSH.",
    detail: "The server's pair command printed no pairing code.",
    mono: true,
  });
  assert.deepEqual(pairingFailure(overSsh, [{ step: "code" }], new ConnectionError({ reason: "tunnel_failed" })), { message: "The SSH forward couldn't be opened.", detail: null });
});

test("ssh kept off the network names the machine, for the screen's own words", () => {
  const refused = new Error(sshRefusalMessage({ kind: "local_network", line: "" }));
  const route = { kind: "ssh", host: "user@example.local", sshPort: 2222, remotePort: 4517, serverCommand: "runnerbox" } as const;
  assert.deepEqual(pairingFailure({ kind: "ssh", route, name: "example.local", code: null }, [], refused), {
    message: "Couldn't reach example.local. It may be off, or macOS is keeping runnerbox off your network.",
    detail: null,
    localNetwork: { name: "example.local" },
  });
  // Out of reach for another reason offers no settings.
  assert.equal(pairingFailure(overSsh, [], new Error(sshRefusalMessage({ kind: "unreachable", line: "" }))).localNetwork, undefined);
});

test("a name not found points to the machines the page sees on the network, and with none keeps today's words", () => {
  const route = { kind: "ssh", host: "user@example.local", sshPort: null, remotePort: 4517, serverCommand: "runnerbox" } as const;
  const failed = pairingFailure({ kind: "ssh", route, name: "user@example.local", code: null }, [], new Error(sshRefusalMessage({ kind: "unresolved", line: "" })));
  const today = "Check the name, and that the machine is on and on this network.";
  assert.equal(failed.message, "No machine called user@example.local was found.");
  assert.equal(pointToFound(failed, []).detail, today);
  // The name itself, announced but not reached, is nothing else to point to.
  assert.equal(pointToFound(failed, ["example.local"]).detail, today);
  const pointing = pointToFound(failed, ["example-2.local"]);
  assert.equal(pointing.message, failed.message);
  assert.equal(pointing.detail, "Check the name, or pick one of the machines below.");
  assert.equal(pointing.notFound?.pointing, true);
  // Any other failure is left alone.
  const denied = pairingFailure({ kind: "ssh", route, name: "user@example.local", code: null }, [], new Error(sshRefusalMessage({ kind: "denied", line: "" })));
  assert.equal(pointToFound(denied, ["example-2.local"]), denied);
});
