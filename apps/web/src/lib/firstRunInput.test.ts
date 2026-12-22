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
  const why = "A pairing link can only carry an https:// address, or http:// to 127.0.0.1 or localhost, with nothing after the host.";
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

test("anything pairing reads as a code is a code: dashes and spaces anywhere, any case, sentence punctuation after it", () => {
  const code = "ABCDE-FGHJK-LMNPQ-RSTUV";
  for (const typed of ["ABCDE-FGHJK-LMNPQRSTUV", "ABCDEFGHJK-LMNPQRSTUV", "ABCDE FGHJK LMNPQRSTUV", "ABCDE-FGHJK-LMNPQ-RSTUV.", "ABCDE-FGHJK-LMNPQ-RSTUV-", "abcde-fghjk-lmnpq-rstuv"]) {
    assert.equal(readFirstRunInput(typed, DESKTOP).kind, "code", typed);
    assert.equal(readCode(typed), code, typed);
  }
});

test("a code that's also a legal ssh host offers the host reading as its own press, and one with spaces or no ssh offers none", () => {
  assert.deepEqual(readFirstRunInput("ABCDE-FGHJK-LMNPQ-RSTUV", DESKTOP), { kind: "code", code: "ABCDE-FGHJK-LMNPQ-RSTUV", orHost: "ABCDE-FGHJK-LMNPQ-RSTUV" });
  assert.deepEqual(readFirstRunInput("buildserverexample01", DESKTOP), { kind: "code", code: "BUILD-SERVE-REXAM-PLE01", orHost: "buildserverexample01" });
  assert.deepEqual(readFirstRunInput("ABCDE FGHJK LMNPQ RSTUV", DESKTOP), { kind: "code", code: "ABCDE-FGHJK-LMNPQ-RSTUV", orHost: null });
  assert.deepEqual(readFirstRunInput("buildserverexample01", DEV), { kind: "code", code: "BUILD-SERVE-REXAM-PLE01", orHost: null });
});

test("partial and mistyped codes never reach ssh on their own: the line says how they fall short, and ssh is a press of its own", () => {
  const cases: ReadonlyArray<readonly [string, string]> = [
    ["ABCDE-FGHJK-LMNPQ", "Not a pairing code: it has 15 letters and digits, and a code has 20."],
    ["ABCDE-FGHJK-LMNPQ-RSTU", "Not a pairing code: it has 19 letters and digits, and a code has 20."],
    ["ABCDE-FGHJK-LMNPQ-RSTUV-W", "Not a pairing code: it has 21 letters and digits, and a code has 20."],
    ["ABC-FGHJK-LMNPQ-RSTUV", "Not a pairing code: it has 18 letters and digits, and a code has 20."],
    ["ABCDE_FGHJK_LMNPQ_RSTUV", "Not a pairing code: a code has dashes, not underscores."],
  ];
  for (const [typed, why] of cases) assert.deepEqual(readFirstRunInput(typed, DESKTOP), { kind: "not-code", why, orHost: typed }, typed);
  // A character no host name has is neither: the line says what the field takes.
  assert.deepEqual(readFirstRunInput("ABCDE-FGHJK-LMNPQ-RSTU%", DESKTOP), { kind: "unknown", why: "Type an SSH host, an address starting with https://, or a pairing code." });
  // Without ssh, the line still says how it falls short, with nothing to offer.
  assert.deepEqual(readFirstRunInput("ABCDE-FGHJK-LMNPQ", DEV), { kind: "not-code", why: "Not a pairing code: it has 15 letters and digits, and a code has 20.", orHost: null });
});

test("a host name has a way through: @, a dot, a port or the ssh config make it a host; a name that's nearly a code gets the press", () => {
  for (const host of ["example", "example-2", "linux-arm64-runner", "github-runner-linux", "linux-runner-east-0001", "web.example.com", "example.invalid", "ubuntu-runner-east.invalid", "ubuntu-runner-east:22"]) {
    assert.equal(readFirstRunInput(host, DESKTOP).kind, "ssh", host);
  }
  assert.deepEqual(readFirstRunInput("deploy@ABCDE-FGHJK-LMNPQ", DESKTOP), { kind: "ssh", host: "deploy@ABCDE-FGHJK-LMNPQ", name: "ABCDE-FGHJK-LMNPQ", sshPort: null });
  assert.deepEqual(readFirstRunInput("ubuntu-runner-east", DESKTOP), {
    kind: "not-code",
    why: "Not a pairing code: it has 16 letters and digits, and a code has 20.",
    orHost: "ubuntu-runner-east",
  });
  assert.deepEqual(readFirstRunInput("ubuntu-runner-east", DESKTOP, ["ubuntu-runner-east"]), { kind: "ssh", host: "ubuntu-runner-east", name: "ubuntu-runner-east", sshPort: null });
});
