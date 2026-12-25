import assert from "node:assert/strict";
import { test } from "node:test";
import type { ClientPlatform } from "@runnerbox/client-runtime";
import { choosePlatform } from "../platform/choosePlatform.ts";
import { firstRun } from "./firstRun.ts";

const serve = (body: string, status = 200) => async () => new Response(body, { status, headers: { "content-type": "application/json" } });

test("with no relay, the first run offers the steps, an address or a code for this machine, and nothing about an account", async () => {
  assert.deepEqual(firstRun(await choosePlatform(undefined, serve("not found", 404), true)), {
    setup: "commands",
    input: { ssh: false, thisMachine: true, hosted: false },
    sshConfig: false,
    network: false,
    connect: "none",
  });
});

test("a hosted deploy skips the setup steps, has no SSH and no server on this machine, and leaves a Connect sign-in to the relay it names", async () => {
  const hostedInput = { ssh: false, thisMachine: false, hosted: true };
  assert.deepEqual(firstRun(await choosePlatform(undefined, serve("{}"), false)), { setup: "note", input: hostedInput, sshConfig: false, network: false, connect: "none" });
  assert.deepEqual(firstRun(await choosePlatform(undefined, serve(JSON.stringify({ relayUrl: "https://relay.example.com" })), false)), {
    setup: "note",
    input: hostedInput,
    sshConfig: false,
    network: false,
    connect: "if-relay-allows",
  });
});

test("the desktop app offers SSH, the hosts in the ssh config, machines on the network, and a Connect sign-in", async () => {
  const connect: NonNullable<ClientPlatform["connect"]> = {
    status: async () => ({ relayUrl: null, signedIn: false }),
    signIn: async () => {},
    signOut: async () => {},
    environments: async () => ({ environments: [], organizationsUnavailable: false }),
    owners: async () => ({ userId: "user_example", owners: [] }),
    requestCredential: async () => assert.fail("not asked"),
    createProofKey: async () => assert.fail("not asked"),
    prove: async () => assert.fail("not asked"),
  };
  const ssh: NonNullable<ClientPlatform["ssh"]> = {
    openTunnel: async () => assert.fail("not asked"),
    closeTunnel: async () => assert.fail("not asked"),
    fetchPairingCode: async () => assert.fail("not asked"),
    configHosts: async () => assert.fail("not asked"),
    browseNetwork: () => assert.fail("not asked"),
  };
  const bridge: ClientPlatform = { catalog: { list: async () => [], save: async () => {}, remove: async () => {} }, ssh, connect };
  assert.deepEqual(firstRun(await choosePlatform(bridge, () => assert.fail("config.json was fetched"), false)), {
    setup: "commands",
    input: { ssh: true, thisMachine: true, hosted: false },
    sshConfig: true,
    network: true,
    connect: "sign-in",
  });
});

test("a page its own server served looks for that server and pairs a code alone with it, with nothing to set up", async () => {
  const choice = await choosePlatform(undefined, serve(JSON.stringify({ self: true })), false, "http://127.0.0.1:4517");
  assert.equal(choice.servedFrom, "http://127.0.0.1:4517");
  assert.equal(choice.relayUrl, undefined);
  assert.deepEqual(firstRun(choice), { setup: "none", input: { ssh: false, thisMachine: true, hosted: true }, sshConfig: false, network: false, connect: "none" });
});
