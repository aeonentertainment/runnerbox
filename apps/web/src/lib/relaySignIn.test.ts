import assert from "node:assert/strict";
import { test } from "node:test";
import type { ClientPlatform } from "@runnerbox/client-runtime";
import { relaySignIn } from "./relaySignIn.ts";

// The desktop bridge's Connect, recording where it was asked to sign in.
function desktopConnect(defaultRelayUrl?: string) {
  const signedInAt: string[] = [];
  const connect: NonNullable<ClientPlatform["connect"]> = {
    status: async () => ({ relayUrl: null, signedIn: false }),
    signIn: async (relayUrl) => void signedInAt.push(relayUrl),
    ...(defaultRelayUrl === undefined ? {} : { defaultRelayUrl }),
    signOut: async () => {},
    environments: async () => ({ environments: [], organizationsUnavailable: false }),
    owners: async () => ({ userId: "user_example", owners: [] }),
    requestCredential: async () => assert.fail("not asked"),
    createProofKey: async () => assert.fail("not asked"),
    prove: async () => assert.fail("not asked"),
  };
  return { connect, signedInAt };
}

test("with no relay in the build, Sign in opens the field to name one", () => {
  const signIn = relaySignIn(desktopConnect().connect);
  assert.equal(signIn?.relay, null);
  assert.equal(signIn?.signIn.kind, "open-field");
});

test("with a relay in the build, one press signs in there", async () => {
  const { connect, signedInAt } = desktopConnect("https://relay.example.com/");
  const signIn = relaySignIn(connect);
  assert.equal(signIn?.relay, "https://relay.example.com");
  assert.equal(signIn?.signIn.kind, "sign-in");
  if (signIn?.signIn.kind === "sign-in") await signIn.signIn.run();
  assert.deepEqual(signedInAt, ["https://relay.example.com"]);
});

test("a second press while a sign-in is in the browser joins it, and a press after it starts another", async () => {
  const started: string[] = [];
  let finish = () => {};
  const { connect } = desktopConnect("https://relay.example.com");
  const signIn = relaySignIn({
    ...connect,
    signIn: (relayUrl) =>
      new Promise<void>((resolve) => {
        started.push(relayUrl);
        finish = resolve;
      }),
  });
  if (signIn?.signIn.kind !== "sign-in") return assert.fail("no one-press sign-in");
  const first = signIn.signIn.run();
  const second = signIn.signIn.run();
  assert.deepEqual(started, ["https://relay.example.com"]);
  finish();
  await Promise.all([first, second]);
  void signIn.signIn.run();
  assert.equal(started.length, 2);
});

test("a build's relay that isn't a plain https origin counts as none", () => {
  for (const malformed of ["http://relay.example.com", "https://relay.example.com/v1", "https://user@relay.example.com", "https://relay.example.com?next=x", "relay.example.com", ""]) {
    const signIn = relaySignIn(desktopConnect(malformed).connect);
    assert.equal(signIn?.relay, null, malformed);
    assert.equal(signIn?.signIn.kind, "open-field", malformed);
  }
});

test("beside a build's relay, Use another relay opens the field, and signs in nowhere by itself", () => {
  const { connect, signedInAt } = desktopConnect("https://relay.example.com");
  assert.equal(relaySignIn(connect)?.useAnother?.kind, "open-field");
  assert.deepEqual(signedInAt, []);
});
