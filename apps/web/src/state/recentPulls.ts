import { RPC_METHODS } from "@runnerbox/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { sessionMay } from "../lib/sessionMay.ts";
import { connectedAtom, serverMethodsAtom, sessionScopesAtom } from "./connections.ts";

// Each repository's pull requests opened in the last 30 days, asked of the server once, when the
// Repositories page is about to ask which to review. Null from a server older than the question,
// a session that may not ask it, or an ask that failed, so the dialog still opens. While there's no
// connection it waits; RepoFirstVisitAsk stops waiting on its own.
export const recentPullsAtom = Atom.family((environmentId: string) =>
  Atom.make((get) => {
    const connection = get(connectedAtom(environmentId));
    const methods = get(serverMethodsAtom(environmentId));
    if (connection === null || AsyncResult.isInitial(methods)) return Effect.never;
    const answered = Option.getOrNull(AsyncResult.value(methods)) ?? [];
    if (!answered.includes(RPC_METHODS.reviewsRecentPulls) || !sessionMay(get(sessionScopesAtom(environmentId)), RPC_METHODS.reviewsRecentPulls)) return Effect.succeed(null);
    return connection.client["reviews.recentPulls"]().pipe(Effect.catchCause(() => Effect.succeed(null)));
  }),
);
