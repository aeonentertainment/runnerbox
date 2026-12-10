import * as Effect from "effect/Effect";
import { Atom } from "effect/reactivity";
import { capabilitiesAtom, connectedAtom } from "./connections.ts";

// A machine's setup check, asked when a page first reads it and again only when refreshed. It's
// forgotten once no page reads it, so opening the page checks again; nothing polls it.
export const machineSetupAtom = Atom.family((environmentId: string) =>
  Atom.make((get) => {
    const connection = get(connectedAtom(environmentId));
    if (connection === null || !get(capabilitiesAtom(environmentId)).machineSetup) return Effect.never;
    return connection.client["runners.setupCheck"]();
  }),
);
