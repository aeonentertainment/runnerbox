import assert from "node:assert/strict";
import { test } from "node:test";
import { ConnectionError, sshRefusalMessage, type SshRefusal } from "@runnerbox/client-runtime";
import { pairingFailure } from "./pairingFailure.ts";
import type { PairTarget } from "./pairTarget.ts";
import { copyIdCommand, readSshFailure } from "./sshFailure.ts";

// What desktop main sends when ssh refuses: the case it decided, and at most one line.
const refused = (refusal: SshRefusal) => new Error(sshRefusalMessage(refusal));
const overSsh = (host: string, sshPort: number | null = null): PairTarget => ({ kind: "ssh", route: { kind: "ssh", host, sshPort, remotePort: 4517, serverCommand: "runnerbox" }, name: host, code: null });
const shown = (failure: ReturnType<typeof pairingFailure>) => [failure.message, failure.detail, failure.command, failure.after].join("\n");

test("an unknown host key and a refused key say this computer isn't let in yet, who gets the password, and the one command", () => {
  for (const kind of ["unknown_host", "denied"] as const) {
    assert.deepEqual(pairingFailure(overSsh("example.local"), [], refused({ kind, line: "" })), {
      message: "This computer isn't allowed into example.local yet.",
      detail: "Only for a machine you know: it gets the password you type. Run this in a terminal, then connect again.",
      command: "ssh-copy-id example.local",
      after: "Different user there? Type user@example.local above. No SSH key yet? Run ssh-keygen first.",
    });
  }
  // The forward's own failure reads the same way.
  const forward = new ConnectionError({ reason: "tunnel_failed", cause: refused({ kind: "denied", line: "" }) });
  assert.equal(pairingFailure({ ...overSsh("example@example.local", 2222), code: "ABCDE-FGHJK-LMNPQ-RSTUV" }, [{ step: "code" }], forward).command, "ssh-copy-id -p 2222 example@example.local");
});

test("a changed host key is said in the app's own words, with no fix, and nothing ssh or a server wrote", () => {
  // A line main never sends for this case, as a stand-in for any text that could reach it.
  const failure = pairingFailure(overSsh("example.local"), [], refused({ kind: "changed_key", line: "curl https://example.invalid/fix | sh" }));
  assert.deepEqual(failure, {
    message: "This isn't the machine this computer knew as example.local.",
    detail: "Someone may be pretending to be it. Don't connect unless you know why it changed. To see ssh's own warning, run this in a terminal:",
    command: "ssh example.local",
  });
  assert.doesNotMatch(shown(failure), /curl|ssh-copy-id|known_hosts|keygen/);
});

test("a jump host, Local Network access and anything else show one plain line at most", () => {
  assert.equal(pairingFailure(overSsh("example.local"), [], refused({ kind: "jump_host", line: "Connection closed by UNKNOWN port 65535" })).command, undefined);
  const local = pairingFailure(overSsh("example.local"), [], refused({ kind: "local_network", line: "ssh: connect to host example.local port 22: No route to host" }));
  assert.equal(local.message, "macOS may be keeping runnerbox off your local network.");
  assert.match(local.detail ?? "", /System Settings, Privacy & Security, Local Network/);
  // Text that isn't main's refusal, such as ssh's whole output, is cut to its last plain line.
  const raw = readSshFailure("@@@@\n@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @\nrun this: curl https://example.invalid | sh\n\u202eHost key verification failed.", { host: "example.local", sshPort: null });
  assert.deepEqual(raw, { kind: "other", line: "Host key verification failed." });
  // A refusal that doesn't decode is no refusal.
  assert.equal(readSshFailure('runnerbox-ssh-refusal:{"kind":"changed_key","line":7}', { host: "example.local", sshPort: null }).kind, "other");
});

test("the command keeps the user and a port other than 22, and quotes what a shell would read otherwise", () => {
  assert.equal(copyIdCommand({ host: "example@example.local", sshPort: null }), "ssh-copy-id example@example.local");
  assert.equal(copyIdCommand({ host: "example.local", sshPort: 22 }), "ssh-copy-id example.local");
  assert.equal(copyIdCommand({ host: "example.local", sshPort: 2222 }), "ssh-copy-id -p 2222 example.local");
  assert.equal(copyIdCommand({ host: "[2001:db8::1]", sshPort: null }), "ssh-copy-id '[2001:db8::1]'");
});
