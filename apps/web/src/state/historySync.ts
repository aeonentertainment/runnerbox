import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { AsyncResult, Atom } from "effect/reactivity";
import { capabilitiesAtom, connectedAtom } from "./connections.ts";

// What a machine's sync of job history from GitHub is doing, pushed as it changes, on a server
// that keeps history itself.
export const historySyncAtom = Atom.family((environmentId: string) =>
  Atom.make((get) => {
    const connection = get(connectedAtom(environmentId));
    if (connection === null || !get(capabilitiesAtom(environmentId)).historySync) return Stream.never;
    return connection.client["history.subscribeSync"]();
  }).pipe(Atom.setIdleTTL("5 minutes")),
);

// Changes whenever a sync on the machine adds jobs, its own or another process's, or finishes. An atom that reads history from
// the machine reads this too, so it asks again at once, and a page fills as the jobs arrive.
export const historyReadAtom = Atom.family((environmentId: string) =>
  Atom.readable((get) => {
    const view = Option.getOrNull(AsyncResult.value(get(historySyncAtom(environmentId))));
    return view?.repos.map(({ repo, reading, added, writtenAt, readAt }) => `${repo} ${reading} ${added} ${writtenAt} ${readAt}`).join("\n") ?? "";
  }),
);
