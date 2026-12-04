import { type AuthScope, RPC_SCOPES, type RpcMethod } from "@runnerbox/contracts";

// Whether a session holding `scopes` may call `method`, by the same table the server checks before
// any handler runs. Controls ask this, so a session never sees what it would only be refused.
export const sessionMay = (scopes: ReadonlyArray<AuthScope>, method: RpcMethod) => RPC_SCOPES[method].every((scope) => scopes.includes(scope));
