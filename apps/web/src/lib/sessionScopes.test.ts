import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { type ClientState, createClientRuntime, type RunnerboxClient, type SavedEnvironment } from "@runnerbox/client-runtime";
import { ALL_SCOPES, RPC_METHODS } from "@runnerbox/contracts";
import { startTestServer } from "@runnerbox/server/src/testing/testServer.ts";
import { capabilitiesOf } from "./serverCapabilities.ts";
import { sessionMay } from "./sessionMay.ts";
import { sessionScopesOf } from "./sessionScopes.ts";

// Paired by address with every scope, and reachable through Connect as well.
const environment: SavedEnvironment = {
  environmentId: "env",
  label: "example",
  routes: [{ kind: "direct", url: "http://127.0.0.1:9" }, { kind: "connect", relayUrl: "https://relay.example.com" }],
  token: "token",
  scopes: ["history:read", "runners:read", "access:write", "threads:operate", "threads:reproduce", "changes:approve"],
  pairedAt: "",
};
const connected = (route: SavedEnvironment["routes"][number], scopes: SavedEnvironment["scopes"]): ClientState => ({
  loaded: true,
  environments: [environment],
  connections: { env: { status: "connected", client: {} as RunnerboxClient, since: 0, route, baseUrl: "http://127.0.0.1:9", scopes } },
  catalogProblem: null,
});
const READ: SavedEnvironment["scopes"] = ["history:read", "runners:read"];

test("over Connect the session's own scopes count, not the ones the machine was paired with", () => {
  const viaConnect = sessionScopesOf(connected(environment.routes[1]!, READ), "env");
  for (const write of [RPC_METHODS.accessSessions, RPC_METHODS.providersSave, RPC_METHODS.inboxSettle, RPC_METHODS.threadsStartTurn, RPC_METHODS.serverUpdate, RPC_METHODS.proposalsList, RPC_METHODS.monitorsStatus]) {
    assert.equal(sessionMay(viaConnect, write), false, write);
  }
  assert.equal(sessionMay(viaConnect, RPC_METHODS.historyRuns), true);
  assert.equal(sessionMay(sessionScopesOf(connected(environment.routes[0]!, environment.scopes), "env"), RPC_METHODS.accessSessions), true);
});

test("nothing may be done without a live session, whatever the pairing or the last session held", () => {
  const offline: ClientState = { loaded: true, environments: [environment], connections: { env: { status: "disconnected", reason: "unreachable", message: "", retryAt: null, scopes: environment.scopes } }, catalogProblem: null };
  assert.deepEqual(sessionScopesOf(offline, "env"), []);
  assert.deepEqual(sessionScopesOf({ loaded: true, environments: [environment], connections: {}, catalogProblem: null }, "env"), []);
});

let server: Awaited<ReturnType<typeof startTestServer>>;
before(async () => {
  server = await startTestServer({ fixtures: false });
});
after(() => server.close());

test("a device paired before the newer scopes existed is offered every control a full session is, by what the server says it holds", async () => {
  const saved = new Map<string, SavedEnvironment>();
  const runtime = createClientRuntime({ catalog: { list: async () => [...saved.values()], save: async (each) => void saved.set(each.environmentId, each), remove: async (id) => void saved.delete(id) } });
  await runtime.load();
  const { code } = await server.createPairingCode(["history:read", "runners:read", "access:write"]);
  const { environmentId } = await runtime.pairDirect(server.baseUrl, code, "older");
  const deadline = Date.now() + 5_000;
  while (runtime.store.getState().connections[environmentId]?.status !== "connected" && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
  const scopes = sessionScopesOf(runtime.store.getState(), environmentId);
  const methods = Object.values(RPC_METHODS);
  assert.deepEqual(capabilitiesOf(methods, scopes), capabilitiesOf(methods));
  assert.deepEqual([...scopes].sort(), [...ALL_SCOPES].sort());
  // While it reconnects, the last session's scopes stay, so controls don't come and go.
  runtime.reconnect(environmentId);
  const reconnecting = runtime.store.getState().connections[environmentId];
  assert.equal(reconnecting?.status, "connecting");
  assert.deepEqual(reconnecting?.scopes, scopes);
  await runtime.remove(environmentId);
});
