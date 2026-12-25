import assert from "node:assert/strict";
import { test } from "node:test";
import { ConnectionError, sshRefusalMessage } from "@runnerbox/client-runtime";
import { pairingFailure } from "./pairingFailure.ts";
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

test("ssh kept off the network names the machine's ssh host and port, for the screen to wait on", () => {
  const refused = new Error(sshRefusalMessage({ kind: "local_network", line: "" }));
  const route = { kind: "ssh", host: "user@example.local", sshPort: 2222, remotePort: 4517, serverCommand: "runnerbox" } as const;
  assert.deepEqual(pairingFailure({ kind: "ssh", route, name: "example.local", code: null }, [], refused), {
    message: "Couldn't reach example.local. It may be off, or macOS is keeping runnerbox off your network.",
    detail: "Turn on runnerbox in Local Network settings, and this connects by itself.",
    localNetwork: { host: "user@example.local", port: 2222 },
  });
  // Out of reach for another reason offers no settings.
  assert.equal(pairingFailure(overSsh, [], new Error(sshRefusalMessage({ kind: "unreachable", line: "" }))).localNetwork, undefined);
});
