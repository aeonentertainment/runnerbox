import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { AsyncResult, Atom } from "effect/reactivity";
import { latest, polledOrFailed } from "../lib/polled.ts";
import { capabilitiesAtom, clientStateAtom, connectedAtom, environmentsAtom } from "./connections.ts";
import { historyReadAtom, historySyncAtom } from "./historySync.ts";
import { inboxWrittenAtom } from "./inbox.ts";

const KEPT = "5 minutes";

// The days as an atom's key, "from|to,from|to", newest first, and back.
export const daysKey = (days: ReadonlyArray<{ readonly from: string; readonly to: string }>) => days.map((day) => `${day.from}|${day.to}`).join(",");
const daysOf = (key: string) => key.split(",").map((pair) => ({ from: pair.slice(0, pair.indexOf("|")), to: pair.slice(pair.indexOf("|") + 1) }));

// What a machine says about each morning's day in `days` (a daysKey), over the connection made at
// `since`, so nothing it said before a reconnect is read as now. Asked every minute, as the Inbox
// is, again after a write to its items, and again when a sync adds jobs. A server older than it is
// never asked.
export const sinceAtom = Atom.family(({ environmentId, days, since }: { readonly environmentId: string; readonly days: string; readonly since: number }) =>
  Atom.make((get) => {
    get(inboxWrittenAtom(environmentId));
    get(historyReadAtom(environmentId));
    const connection = get(connectedAtom(environmentId));
    if (connection === null || connection.since !== since || !get(capabilitiesAtom(environmentId)).since) return Stream.never;
    return polledOrFailed(connection.client["inbox.since"]({ days: daysOf(days) }), "60 seconds");
  }).pipe(latest, Atom.setIdleTTL(KEPT)),
);

// Every saved machine for the line: whether it's connected and can be asked, its facts once this
// connection answered them and not while it's asking again, and its history sync, when its server
// keeps history. A server too old to be asked is left out, as one that isn't connected is.
export const sinceAnswersAtom = Atom.family((days: string) =>
  Atom.readable((get) =>
    get(environmentsAtom).map(({ environmentId }) => {
      const connection = get(clientStateAtom).connections[environmentId];
      const connected = connection?.status === "connected" && get(capabilitiesAtom(environmentId)).since;
      const result = connected ? get(sinceAtom({ environmentId, days, since: connection.since })) : null;
      const facts = result !== null && AsyncResult.isSuccess(result) && !result.waiting ? result.value : null;
      const sync = Option.getOrNull(AsyncResult.value(get(historySyncAtom(environmentId))));
      return { environmentId, connected, facts, sync };
    }),
  ),
);
