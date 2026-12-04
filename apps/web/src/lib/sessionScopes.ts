import type { ClientState } from "@runnerbox/client-runtime";

// The scopes of the session an environment is connected with, or, while it isn't, the ones it was
// paired with. Over Connect they're only ever what a key-bound session is granted.
export function sessionScopesOf(state: ClientState, environmentId: string) {
  const connection = state.connections[environmentId];
  if (connection?.status === "connected") return connection.scopes;
  return state.environments.find((environment) => environment.environmentId === environmentId)?.scopes ?? [];
}
