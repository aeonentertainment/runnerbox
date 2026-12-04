import { useAtomValue } from "@effect/atom-react";
import type { RpcMethod } from "@runnerbox/contracts";
import { sessionMay } from "../lib/sessionMay.ts";
import { sessionScopesAtom } from "../state/connections.ts";

// Whether the session with an environment may call a method, for a control with no capability of
// its own to decide whether it shows.
export function useMay(environmentId: string) {
  const scopes = useAtomValue(sessionScopesAtom(environmentId));
  return (method: RpcMethod) => sessionMay(scopes, method);
}
