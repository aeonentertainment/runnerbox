import assert from "node:assert/strict";
import { test } from "node:test";
import type { ClientState, RunnerboxClient, SavedEnvironment } from "@runnerbox/client-runtime";
import { RPC_METHODS } from "@runnerbox/contracts";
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
});

test("over Connect the session's own scopes count, not the ones the machine was paired with", () => {
  const viaConnect = sessionScopesOf(connected(environment.routes[1]!, ["history:read", "runners:read"]), "env");
  for (const write of [RPC_METHODS.accessSessions, RPC_METHODS.providersSave, RPC_METHODS.inboxSettle, RPC_METHODS.threadsStartTurn, RPC_METHODS.serverUpdate, RPC_METHODS.proposalsList, RPC_METHODS.monitorsStatus]) {
    assert.equal(sessionMay(viaConnect, write), false, write);
  }
  assert.equal(sessionMay(viaConnect, RPC_METHODS.historyRuns), true);
  // By address, or while disconnected, what it was paired with.
  assert.equal(sessionMay(sessionScopesOf(connected(environment.routes[0]!, environment.scopes), "env"), RPC_METHODS.accessSessions), true);
  assert.equal(sessionMay(sessionScopesOf({ loaded: true, environments: [environment], connections: {} }, "env"), RPC_METHODS.accessSessions), true);
});
