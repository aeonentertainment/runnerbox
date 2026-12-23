import { type Announcement, RPC_METHODS } from "@runnerbox/contracts";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { AsyncResult, Atom } from "effect/reactivity";
import { polled } from "../lib/polled.ts";
import { sessionMay } from "../lib/sessionMay.ts";
import { connectedAtom, serverMethodsAtom, sessionScopesAtom } from "./connections.ts";

// Whether a machine announces itself on its local network, asked every minute while a page reads
// it; never asked by a session that may not, or of a server older than the question.
const askedAtom = Atom.family((environmentId: string) =>
  Atom.make((get) => {
    const connection = get(connectedAtom(environmentId));
    const methods = Option.getOrNull(AsyncResult.value(get(serverMethodsAtom(environmentId)))) ?? [];
    if (connection === null || !methods.includes(RPC_METHODS.serverAnnouncement) || !sessionMay(get(sessionScopesAtom(environmentId)), RPC_METHODS.serverAnnouncement)) return Stream.never;
    return polled(connection.client["server.announcement"](), "60 seconds");
  }).pipe(Atom.setIdleTTL("5 minutes")),
);

// Turning it on or off answers with the state as it now is, which shows until the next ask.
export const announcementAtom = Atom.family((environmentId: string) =>
  Atom.writable(
    (get) => get(askedAtom(environmentId)),
    (ctx, view: Announcement) => ctx.setSelf(AsyncResult.success(view)),
    (refresh) => refresh(askedAtom(environmentId)),
  ).pipe(Atom.setIdleTTL("5 minutes")),
);
