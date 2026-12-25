import type { ConnectionState } from "@runnerbox/client-runtime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { capabilitiesOf, NO_CAPABILITIES } from "../lib/serverCapabilities.ts";
import { sessionScopesOf } from "../lib/sessionScopes.ts";
import { runtime } from "../runtime.ts";
import { useKnownMethods } from "./knownMethods.ts";

// The client runtime's saved environments and their connections, as atoms, the way T3 Code's state
// reads its connection runtime. An atom built on a connection runs again only when that connection
// changes, so a reconnect brings fresh answers while the last ones stay shown.

// Everything the runtime's store holds, updated as it changes.
export const clientStateAtom = Atom.readable((get) => {
  get.addFinalizer(runtime.store.subscribe((state) => get.setSelf(state)));
  return runtime.store.getState();
});

export const environmentsAtom = Atom.readable((get) => get(clientStateAtom).environments);

type Connected = Extract<ConnectionState, { status: "connected" }>;

// One environment's connection while it's up, and null otherwise.
export const connectedAtom = Atom.family((environmentId: string) =>
  Atom.readable((get): Connected | null => {
    const connection = get(clientStateAtom).connections[environmentId];
    return connection?.status === "connected" ? connection : null;
  }),
);

// One environment's connection status, which a page shows beside what it last heard.
export const connectionStatusAtom = Atom.family((environmentId: string) => Atom.readable((get) => get(clientStateAtom).connections[environmentId]?.status));

// The methods an environment's server answers, asked once per connection. Null from a server
// older than being asked, which refuses the request as an unknown method.
export const serverMethodsAtom = Atom.family((environmentId: string) =>
  Atom.make((get) => {
    const connection = get(connectedAtom(environmentId));
    if (connection === null) return Effect.never;
    return connection.client["server.methods"]().pipe(
      Effect.catchDefect((defect) => (String(defect).includes("Unknown request tag") ? Effect.succeed(null) : Effect.die(defect))),
      Effect.tap((methods) => Effect.sync(() => useKnownMethods.getState().remember(environmentId, methods))),
    );
  }),
);

export const sessionScopesAtom = Atom.family((environmentId: string) => Atom.readable((get) => sessionScopesOf(get(clientStateAtom), environmentId)));

// What an environment's server can do, from the methods it answers, and its session may. Before it
// has answered, what it answered last time, so an app opened while it's offline keeps its pages;
// nothing newer is offered for a server never heard from.
export const capabilitiesAtom = Atom.family((environmentId: string) =>
  Atom.readable((get) =>
    Option.match(AsyncResult.value(get(serverMethodsAtom(environmentId))), {
      onNone: () => {
        const known = useKnownMethods.getState().byEnvironment[environmentId];
        return known === undefined ? NO_CAPABILITIES : capabilitiesOf(known, get(sessionScopesAtom(environmentId)));
      },
      onSome: (methods) => capabilitiesOf(methods, get(sessionScopesAtom(environmentId))),
    }),
  ),
);
