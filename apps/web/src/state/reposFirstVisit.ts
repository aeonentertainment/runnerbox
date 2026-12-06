import { Atom } from "effect/reactivity";
import type { FirstVisit } from "../lib/reposFirstVisit.ts";

// Whether the Repositories page has asked which repositories to review, per machine, for as long
// as the app is open, so leaving the page and coming back doesn't ask again.
export const reposFirstVisitAtom = Atom.family((_environmentId: string) => Atom.make<FirstVisit>("undecided").pipe(Atom.keepAlive));
