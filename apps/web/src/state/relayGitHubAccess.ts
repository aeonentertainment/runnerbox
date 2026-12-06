import { RPC_METHODS } from "@runnerbox/contracts";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { AsyncResult, Atom } from "effect/reactivity";
import { polled } from "../lib/polled.ts";
import { sessionMay } from "../lib/sessionMay.ts";
import { connectedAtom, serverMethodsAtom, sessionScopesAtom } from "./connections.ts";

// Whether a machine's linked relay may check its GitHub access, which is what lets a review post
// as the App with a bot pass. Asked every minute while a page reads it; never answered to a
// session that may not ask, or by a server older than the question.
export const relayGitHubAccessAtom = Atom.family((environmentId: string) =>
  Atom.make((get) => {
    const connection = get(connectedAtom(environmentId));
    const methods = Option.getOrNull(AsyncResult.value(get(serverMethodsAtom(environmentId)))) ?? [];
    if (connection === null || !methods.includes(RPC_METHODS.connectGitHubAccess) || !sessionMay(get(sessionScopesAtom(environmentId)), RPC_METHODS.connectGitHubAccess)) return Stream.never;
    return polled(connection.client["connect.githubAccess"](), "60 seconds");
  }).pipe(Atom.setIdleTTL("5 minutes")),
);
