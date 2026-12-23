import assert from "node:assert/strict";
import { test } from "node:test";
import { ConnectionError } from "@runnerbox/client-runtime";
import { NOT_ALLOWED_NOTE, pairingFailure } from "./pairingFailure.ts";
import type { PairTarget } from "./pairTarget.ts";
import { copyIdCommand, readSshFailure } from "./sshFailure.ts";

// What OpenSSH 10.5 printed, run as the desktop runs it (BatchMode=yes) against a throwaway sshd
// on loopback, named example.invalid through a fixture config.
const UNKNOWN_HOST = "Host key verification failed.";
const DENIED = "example@127.0.0.1: Permission denied (publickey).";
const CHANGED_KEY = "@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@\n@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @\n@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@\nIT IS POSSIBLE THAT SOMEONE IS DOING SOMETHING NASTY!\nSomeone could be eavesdropping on you right now (man-in-the-middle attack)!\nIt is also possible that a host key has just been changed.\nThe fingerprint for the ED25519 key sent by the remote host is\nSHA256:WPGkJUXsIn0BJmRlEWejWr2Q/a6Q3OtFXHlCNq2NqNE.\nPlease contact your system administrator.\nAdd correct host key in /tmp/rbssh/known_hosts to get rid of this message.\nOffending ED25519 key in /tmp/rbssh/known_hosts:1\nHost key for example.invalid has changed and you have requested strict checking.\nHost key verification failed.";
// What OpenSSH 8 and 9 print first for an unknown host under strict checking.
const UNKNOWN_HOST_OLDER = "No ED25519 host key is known for example.invalid and you have requested strict checking.\nHost key verification failed.";

const route = { host: "example.invalid", sshPort: null };
const overSsh = (host: string, sshPort: number | null = null): PairTarget => ({ kind: "ssh", route: { kind: "ssh", host, sshPort, remotePort: 4517, serverCommand: "runnerbox" }, name: host, code: null });

test("an unknown host key and a refused key both read as not allowed in yet, with the one command that fixes both", () => {
  for (const output of [UNKNOWN_HOST, UNKNOWN_HOST_OLDER, DENIED]) {
    assert.deepEqual(readSshFailure(output, route), { kind: "not_allowed", host: "example.invalid", command: "ssh-copy-id example.invalid" });
  }
  assert.deepEqual(pairingFailure(overSsh("example.local"), [], new Error(DENIED)), {
    message: "This computer isn't allowed into example.local yet.",
    detail: NOT_ALLOWED_NOTE,
    command: "ssh-copy-id example.local",
  });
});

test("a changed host key is shown as ssh said it, with no fix offered", () => {
  const read = pairingFailure(overSsh("example.local"), [], new Error(CHANGED_KEY));
  assert.equal(read.detail, CHANGED_KEY);
  assert.equal(read.verbatim, true);
  assert.equal(read.command, undefined);
  assert.doesNotMatch(read.message, /ssh-copy-id|ssh-keygen|known_hosts/);
});

test("the forward's own failure is read the same way as fetching a code", () => {
  const forward = new ConnectionError({ reason: "tunnel_failed", cause: new Error(UNKNOWN_HOST) });
  assert.equal(pairingFailure({ ...overSsh("example.local"), code: "ABCDE-FGHJK-LMNPQ-RSTUV" }, [{ step: "code" }], forward).command, "ssh-copy-id example.local");
});

test("the command keeps the user and a port other than 22, and quotes what a shell would read otherwise", () => {
  assert.equal(copyIdCommand("example@example.local", null), "ssh-copy-id example@example.local");
  assert.equal(copyIdCommand("example.local", 22), "ssh-copy-id example.local");
  assert.equal(copyIdCommand("example.local", 2222), "ssh-copy-id -p 2222 example.local");
  assert.equal(copyIdCommand("[2001:db8::1]", null), "ssh-copy-id '[2001:db8::1]'");
});

test("anything else keeps ssh's last line, as before", () => {
  assert.deepEqual(readSshFailure("ssh: connect to host example.invalid port 22: Connection refused", route), { kind: "other", line: "ssh: connect to host example.invalid port 22: Connection refused" });
  // A remote command that can't run says "Permission denied" too, but not ssh's way.
  assert.equal(readSshFailure("bash: line 1: /home/example/runnerbox/runnerbox.js: Permission denied", route).kind, "other");
});
