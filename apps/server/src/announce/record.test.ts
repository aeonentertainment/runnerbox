import assert from "node:assert/strict";
import { test } from "node:test";
import { linuxResponder } from "./hostFacts.ts";
import { announceRecord } from "./record.ts";

test("the record says the machine's name, that it is runnerbox's SSH, and its format, and nothing else", () => {
  assert.deepEqual(announceRecord("example.lan"), { name: "example", port: 22, txt: { v: "1" } });
});

test("a name SSH couldn't reach as <name>.local, or localhost, announces nothing", () => {
  for (const name of ["", "-example", "example-", "ex ample", "exa_mple", "x".repeat(64), "example's", "localhost", "LocalHost.localdomain"]) assert.equal(announceRecord(name), null, name);
});

// /proc/net/udp as Linux prints it, with Avahi on 0.0.0.0:5353 (14E9) at inode 21345.
const UDP = `  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode ref pointer drops
  611: 00000000:14E9 00000000:0000 07 00000000:00000000 00:00000000 00000000   104        0 21345 2 0000000000000000 0
  987: 3500007F:0035 00000000:0000 07 00000000:00000000 00:00000000 00000000   991        0 18842 2 0000000000000000 0`;

test("a Linux responder is another program on UDP 5353, never this process's own announcer", () => {
  assert.equal(linuxResponder([UDP, ""], new Set()), true);
  assert.equal(linuxResponder([UDP, ""], new Set(["21345"])), false);
  assert.equal(linuxResponder([UDP.split("\n").filter((line) => !line.includes(":14E9")).join("\n"), ""], new Set()), false);
  assert.equal(linuxResponder(["", ""], new Set()), false);
});
