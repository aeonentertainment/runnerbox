import assert from "node:assert/strict";
import { test } from "node:test";
import { ConnectionError } from "@runnerbox/client-runtime";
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
