import type { ClientState } from "@runnerbox/client-runtime";
import type { AuthScope } from "@runnerbox/contracts";

const NONE: ReadonlyArray<AuthScope> = [];

// What an environment's session may do now: the scopes its server said this live session holds.
// While it isn't connected, nothing, whatever an earlier session or the pairing held, so a control
// that acts is offered only where the act can reach a session that may do it. Over Connect they're
// only ever what a key-bound session is granted. Every "may I" in the app goes through this.
export function sessionScopesOf(state: ClientState, environmentId: string) {
  const connection = state.connections[environmentId];
  return connection?.status === "connected" ? connection.scopes : NONE;
}
