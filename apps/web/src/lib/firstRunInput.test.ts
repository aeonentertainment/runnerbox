import assert from "node:assert/strict";
import { test } from "node:test";
import { type InputRules, inputHint, readCode, readFirstRunInput } from "./firstRunInput.ts";

const DESKTOP: InputRules = { ssh: true, thisMachine: true, hosted: false };
const DEV: InputRules = { ssh: false, thisMachine: true, hosted: false };
const HOSTED: InputRules = { ssh: false, thisMachine: false, hosted: true };

test("a bare name or user@name is an SSH host where the app has ssh, and the line says the app fetches the code", () => {
  const plain = readFirstRunInput("  example ", DESKTOP);
  assert.deepEqual(plain, { kind: "ssh", host: "example", name: "example", sshPort: null });
  assert.equal(inputHint(plain), "SSH host. The app asks example for a pairing code.");
  assert.deepEqual(readFirstRunInput("deploy@example", DESKTOP), { kind: "ssh", host: "deploy@example", name: "example", sshPort: null });
});

test("a port after the host goes to ssh's -p, since ssh takes none in its destination, and a bad one says so", () => {
  const ported = readFirstRunInput("deploy@example:2222", DESKTOP);
  assert.deepEqual(ported, { kind: "ssh", host: "deploy@example", name: "example", sshPort: 2222 });
  assert.equal(inputHint(ported), "SSH host, port 2222. The app asks example for a pairing code.");
  assert.equal(readFirstRunInput("example:99999", DESKTOP).kind, "unknown");
  assert.equal(readFirstRunInput("example:ssh", DESKTOP).kind, "unknown");
  assert.deepEqual(readFirstRunInput("example:", DESKTOP), { kind: "unknown", why: "Put the SSH port after the colon, or leave the colon off." });
});

test("an IPv6 host is one, bare or in brackets, and only brackets let a port follow it", () => {
  assert.deepEqual(readFirstRunInput("2001:db8::1", DESKTOP), { kind: "ssh", host: "2001:db8::1", name: "2001:db8::1", sshPort: null });
  assert.deepEqual(readFirstRunInput("deploy@[2001:db8::1]:2222", DESKTOP), { kind: "ssh", host: "deploy@2001:db8::1", name: "2001:db8::1", sshPort: 2222 });
});

test("a name ssh would read as an option, or one with spaces, is never taken for a host", () => {
  assert.equal(readFirstRunInput("-oProxyCommand=evil", DESKTOP).kind, "unknown");
  assert.equal(readFirstRunInput("example; rm -rf", DESKTOP).kind, "unknown");
});

test("a bare word where the app has no ssh says what the field takes instead", () => {
  const input = readFirstRunInput("example", DEV);
  assert.deepEqual(input, { kind: "unknown", why: "Type an address starting with https://, or a pairing code." });
  assert.equal(readFirstRunInput("example", HOSTED).kind, "unknown");
});

test("a code is read whatever its case, spaces or dashes, and pairs with this machine only where the platform offers one", () => {
  const typed = readFirstRunInput("abcde fghjk-lmnpq RSTUV", DESKTOP);
  assert.deepEqual(typed, { kind: "code", code: "ABCDE-FGHJK-LMNPQ-RSTUV", orHost: null });
  assert.equal(inputHint(typed), "Pairing code. The app pairs with the server on this machine.");
  assert.deepEqual(readFirstRunInput("ABCDEFGHJKLMNPQRSTUV", DEV), { kind: "code", code: "ABCDE-FGHJK-LMNPQ-RSTUV", orHost: null });
  assert.equal(readFirstRunInput("ABCDE-FGHJK-LMNPQ-RSTUV", HOSTED).kind, "unknown");
  assert.equal(readCode("ABCDE-FGHJK"), null);
  assert.equal(readCode("ABCDE-FGHJK-LMNPQ-RSTU!"), null);
});

test("an address is its origin, a path dropped, on the desktop; the hosted page keeps its rule of an origin alone", () => {
  const address = readFirstRunInput("https://box.example.com/some/path", DESKTOP);
  assert.deepEqual(address, { kind: "address", address: "https://box.example.com", host: "box.example.com" });
  assert.equal(inputHint(address), "Address. Next, the pairing code box.example.com printed.");
  assert.equal(readFirstRunInput("https://box.example.com/some/path", HOSTED).kind, "unknown");
  assert.deepEqual(readFirstRunInput("https://box.example.com/", HOSTED), { kind: "address", address: "https://box.example.com", host: "box.example.com" });
  assert.equal(readFirstRunInput("http://box.example.com", HOSTED).kind, "unknown");
  assert.equal(readFirstRunInput("http://127.0.0.1:4517", HOSTED).kind, "address");
  assert.equal(readFirstRunInput("ftp://box.example.com", DESKTOP).kind, "unknown");
});

test("an IPv6 address keeps its brackets", () => {
  assert.deepEqual(readFirstRunInput("http://[::1]:4517", DESKTOP), { kind: "address", address: "http://[::1]:4517", host: "[::1]:4517" });
});

test("a pairing link gives the address and code together, with the host it pairs with in full", () => {
  const link = readFirstRunInput("https://app.example.com/pair#address=https%3A%2F%2Fbox.example.com&code=ABCDE-FGHJK-LMNPQ-RSTUV", HOSTED);
  assert.deepEqual(link, { kind: "link", address: "https://box.example.com", host: "box.example.com", code: "ABCDE-FGHJK-LMNPQ-RSTUV" });
  // One that can't be used is refused as a link on every platform, never read as the app's own address.
  const refused = "https://app.example.com/pair#address=http%3A%2F%2Fbox.example.com&code=ABCDE-FGHJK-LMNPQ-RSTUV";
  const why = "This pairing link's server address isn't one the app pairs with: https://, or http:// to 127.0.0.1 or localhost, with nothing after the host.";
  assert.deepEqual(readFirstRunInput(refused, HOSTED), { kind: "unknown", why });
  assert.deepEqual(readFirstRunInput(refused, DESKTOP), { kind: "unknown", why });
  assert.deepEqual(readFirstRunInput("https://app.example.com/pair#address=https%3A%2F%2Fbox.example.com&code=no!", DESKTOP), {
    kind: "unknown",
    why: "This pairing link's code isn't one runnerbox pair prints.",
  });
});

test("empty text is nothing yet, with no line under the field", () => {
  assert.equal(inputHint(readFirstRunInput("   ", DESKTOP)), null);
});

test("something shaped like a pairing code is never handed to ssh: the line says what's wrong with it", () => {
  const cases: ReadonlyArray<readonly [string, string]> = [
    ["ABCDE-FGHJK-LMNPQ-RSTUV.", 'Looks like a pairing code with "." after it. Take that off.'],
    ["ABCDE-FGHJK-LMNPQ-RSTU", "Looks like a pairing code, but it has 19 letters and digits, and a code has 20."],
    ["ABCDE-FGHJK-LMNPQ-RSTUVW", "Looks like a pairing code, but it has 21 letters and digits, and a code has 20."],
    ["ABCDE_FGHJK_LMNPQ_RSTUV", "Looks like a pairing code, but a code has dashes, not underscores."],
  ];
  for (const [typed, why] of cases) assert.deepEqual(readFirstRunInput(typed, DESKTOP), { kind: "not-code", why, orHost: null }, typed);
});

test("one run of letters and digits could be a code or a host: the field takes the code reading and offers the host in one press", () => {
  assert.deepEqual(readFirstRunInput("buildserverexample01", DESKTOP), { kind: "code", code: "BUILD-SERVE-REXAM-PLE01", orHost: "buildserverexample01" });
  assert.deepEqual(readFirstRunInput("buildserverexample", DESKTOP), {
    kind: "not-code",
    why: "Looks like a pairing code, but it has 18 letters and digits, and a code has 20.",
    orHost: "buildserverexample",
  });
  // Without ssh there's no host reading to offer, and user@ always says it's a host.
  assert.deepEqual(readFirstRunInput("buildserverexample01", DEV), { kind: "code", code: "BUILD-SERVE-REXAM-PLE01", orHost: null });
  assert.deepEqual(readFirstRunInput("deploy@buildserverexample01", DESKTOP), { kind: "ssh", host: "deploy@buildserverexample01", name: "buildserverexample01", sshPort: null });
});

test("ordinary host names stay hosts", () => {
  for (const host of ["example", "example-2", "build-host-node1", "web.example.com", "example.invalid"]) assert.equal(readFirstRunInput(host, DESKTOP).kind, "ssh", host);
});
