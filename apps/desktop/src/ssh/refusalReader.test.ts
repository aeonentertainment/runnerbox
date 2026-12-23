import assert from "node:assert/strict";
import { test } from "node:test";
import { sshRefusalReader } from "./refusalReader.ts";
import { BANNER, CHANGED_KEY, CHANGED_KEY_CARRIES_ON, CHANGED_KEY_THEN_PLAIN_BANNER, DENIED, JUMP_DENIED, JUMP_UNKNOWN, TOO_MANY_KEYS, UNKNOWN_HOST } from "./testing/sshOutput.ts";

// Feeds output the way a pipe may split it: in small pieces that cut lines anywhere.
const read = (output: string, platform: NodeJS.Platform = "darwin", piece = 7) => {
  const reader = sshRefusalReader(platform);
  for (let at = 0; at < output.length; at += piece) reader.push(output.slice(at, at + piece));
  return reader.end("ssh exited 255");
};

test("a changed host key wins over everything after it, a long banner and a refusal included, and none of the output is kept", () => {
  assert.ok(CHANGED_KEY_THEN_PLAIN_BANNER.length > 3500);
  assert.deepEqual(read(CHANGED_KEY_THEN_PLAIN_BANNER), { kind: "changed_key", line: "" });
  assert.deepEqual(read(CHANGED_KEY_CARRIES_ON), { kind: "changed_key", line: "" });
  assert.deepEqual(read(CHANGED_KEY), { kind: "changed_key", line: "" });
});

test("a banner that claims a changed key is taken as one, so the app's own warning shows and never the banner", () => {
  assert.deepEqual(read(DENIED), { kind: "changed_key", line: "" });
});

test("an unknown host key and a refused key are told apart from the rest", () => {
  assert.deepEqual(read(UNKNOWN_HOST), { kind: "unknown_host", line: "" });
  const refused = DENIED.replace(BANNER, "");
  assert.deepEqual(read(refused), { kind: "denied", line: "" });
});

test("a failure at a jump host is the jump host's, not the target's", () => {
  assert.equal(read(JUMP_UNKNOWN).kind, "jump_host");
  assert.deepEqual(read(JUMP_DENIED.replace(BANNER, "")), { kind: "jump_host", line: "Connection closed by UNKNOWN port 65535" });
});

test("too many keys says so, not the closing line", () => {
  assert.deepEqual(read(TOO_MANY_KEYS.replace(BANNER, "")), { kind: "other", line: "Received disconnect from 127.0.0.1 port 28222:2: Too many authentication failures" });
});

test("no route to host on macOS points at Local Network access, and elsewhere is just the line", () => {
  const line = "ssh: connect to host example.local port 22: No route to host";
  assert.deepEqual(read(`${line}\n`, "darwin"), { kind: "local_network", line });
  assert.deepEqual(read(`${line}\n`, "linux"), { kind: "other", line });
});

test("what's passed on is one plain, bounded line, whatever the server wrote", () => {
  const hostile = `ssh: Could not resolve hostname \u202eexample\u0007\r\x1b[31m${"x".repeat(500)}\n`;
  const { line } = read(hostile);
  assert.ok(line.length <= 200);
  assert.doesNotMatch(line, /[\u0000-\u001f\u202e]/);
  assert.equal(read("").line, "ssh exited 255");
  // A line far longer than any of ssh's is read in pieces, not held.
  assert.ok(read(`${"y".repeat(100_000)}\n`, "darwin", 4096).line.length <= 200);
});
