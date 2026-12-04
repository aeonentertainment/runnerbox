import type { ClientState } from "@runnerbox/client-runtime";
import { heldScopes } from "@runnerbox/contracts";

// The scopes an environment's session holds, as its server said, kept through a reconnect. Before
// any session has answered, the ones it was paired with, read as the server reads them. Over
// Connect they're only ever what a key-bound session is granted.
export function sessionScopesOf(state: ClientState, environmentId: string) {
  const scopes = state.connections[environmentId]?.scopes;
  if (scopes !== undefined) return scopes;
  const saved = state.environments.find((environment) => environment.environmentId === environmentId);
  return saved === undefined ? [] : heldScopes(saved.scopes, false);
}
