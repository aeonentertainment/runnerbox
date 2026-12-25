import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { AsyncResult, Atom } from "effect/reactivity";
import { latest, polledOrFailed } from "../lib/polled.ts";
import { capabilitiesAtom, connectedAtom, environmentsAtom } from "./connections.ts";
import { everywhere } from "./everywhere.ts";
import { historyReadAtom } from "./historySync.ts";

// Each machine's job history as atoms: the repositories it has logs for, a repository's runs over a
// range, and one job attempt's steps, memory and CPU.

// How long an answer outlives the last page that read it, so coming back shows it at once.
const KEPT = "5 minutes";

// The repositories a machine has job logs for, asked every five minutes, since a new one appears
// only with its first job, and again as the machine's sync reads one. A failure shows until an ask answers.
export const reposAtom = Atom.family((environmentId: string) =>
  Atom.make((get) => {
    get(historyReadAtom(environmentId));
    const connection = get(connectedAtom(environmentId));
    return connection === null ? Stream.never : polledOrFailed(connection.client["history.repos"](), "5 minutes");
  }).pipe(latest, Atom.setIdleTTL(KEPT)),
);

// Every repository any saved machine has job logs for, each once.
export const reposEverywhereAtom = Atom.readable((get) => [
  ...new Set(get(environmentsAtom).flatMap(({ environmentId }) => Option.getOrElse(AsyncResult.value(get(reposAtom(environmentId))), (): ReadonlyArray<string> => []))),
]);

type Runs = { readonly environmentId: string; readonly repo: string | undefined; readonly days: number };

// A repository's runs over the last `days` on a machine, the newest first, asked every minute,
// since jobs finish all the time, and again as the machine's sync adds them. A failure shows beside
// the last list until an ask answers. Nothing is asked until the repository is known.
export const runsAtom = Atom.family(({ environmentId, repo, days }: Runs) =>
  Atom.make((get) => {
    get(historyReadAtom(environmentId));
    const connection = get(connectedAtom(environmentId));
    return connection === null || repo === undefined ? Stream.never : polledOrFailed(connection.client["history.runs"]({ repo, days, limit: 2000 }), "60 seconds");
  }).pipe(latest, Atom.setIdleTTL(KEPT)),
);

type Job = { readonly environmentId: string; readonly repo: string; readonly jobId: number };

// One job attempt's steps, memory and CPU, asked once, on a server new enough to have them.
export const jobResourcesAtom = Atom.family(({ environmentId, repo, jobId }: Job) =>
  Atom.make((get) => {
    const connection = get(connectedAtom(environmentId));
    return connection === null || !get(capabilitiesAtom(environmentId)).jobResources ? Effect.never : connection.client["history.jobResources"]({ repo, jobId });
  }).pipe(Atom.setIdleTTL(KEPT)),
);

// One job's log from GitHub, asked once, when the run page opens it, on a server that can read it.
export const jobLogAtom = Atom.family(({ environmentId, repo, jobId }: Job) =>
  Atom.make((get) => {
    const connection = get(connectedAtom(environmentId));
    return connection === null || !get(capabilitiesAtom(environmentId)).jobLog ? Effect.never : connection.client["history.jobLog"]({ repo, jobId });
  }).pipe(Atom.setIdleTTL(KEPT)),
);

// What a failing test in one job expected and got, asked once, when a page about that failure opens.
export const jobFailureAtom = Atom.family(({ environmentId, repo, jobId }: Job) =>
  Atom.make((get) => {
    const connection = get(connectedAtom(environmentId));
    return connection === null || !get(capabilitiesAtom(environmentId)).jobFailure ? Effect.never : connection.client["history.jobFailure"]({ repo, jobId });
  }).pipe(Atom.setIdleTTL(KEPT)),
);

type Totals = { readonly environmentId: string; readonly days: number; readonly repo: string | null };

// A machine's jobs, time and reviews each day over the last `days`, for one repository or all of
// them, asked every minute and as the machine's sync adds jobs. A failure shows beside the last answer until an ask answers, which on a
// server older than daily totals is never.
export const dailyTotalsAtom = Atom.family(({ environmentId, days, repo }: Totals) =>
  Atom.make((get) => {
    get(historyReadAtom(environmentId));
    const connection = get(connectedAtom(environmentId));
    return connection === null ? Stream.never : polledOrFailed(connection.client["history.dailyTotals"]({ days, ...(repo === null ? {} : { repo }) }), "60 seconds");
  }).pipe(latest, Atom.setIdleTTL(KEPT)),
);
export const dailyTotalsEverywhereAtom = Atom.family(({ days, repo }: { readonly days: number; readonly repo: string | null }) => everywhere((environmentId) => dailyTotalsAtom({ environmentId, days, repo })));
