import { readSshRefusal, type SshRoute } from "@runnerbox/client-runtime";
import { type RunConfig, runConfig } from "../localNetwork/sshTarget.ts";
import type { Look } from "../network/shortLook.ts";
import { configArgs } from "./command.ts";
import { candidatesFor, mdnsName, planFor, savesUnderRoot, trialOptions } from "./renamedPlan.ts";

// After ssh fails for a route, tries it again as the same machine under another name, as
// `renamedPlan` allows. `attempt` runs the same ssh with extra options and rejects when it fails;
// its signal stops it while it runs. What proves the machine is ssh's own host key check, before
// any key, code or command output is sent, so a name that fails it gets nothing.

export type Attempt<T> = (extra: ReadonlyArray<string>, signal: AbortSignal) => Promise<T>;
// What a try that worked gave, and for a numbered name, the host to save the route under.
export type Found<T> = { readonly value: T; readonly host?: string };
export type RenamedSearch = <T>(route: SshRoute, failure: unknown, attempt: Attempt<T>, signal: AbortSignal) => Promise<Found<T> | null>;

// The most names one search tries, and how long each try and the whole search, browse included,
// may take: short, since a connect waits on it and then tries the next route.
const LIMITS = { most: 4, trialMs: 5_000, searchMs: 12_000 };
// How long a name that failed isn't tried again for the same key: long for one that showed another
// key, short for a failure that may pass (not found, out of reach, timed out, closed).
const REST = { wrongKeyMs: 10 * 60_000, otherMs: 60_000 };
// Names remembered, either way, before the oldest are forgotten.
const MOST_REMEMBERED = 64;

const kindOf = (failure: unknown) => (failure instanceof Error ? readSshRefusal(failure.message)?.kind : undefined);

const remember = <V>(map: Map<string, V>, key: string, value: V) => {
  map.delete(key);
  map.set(key, value);
  const oldest = map.keys().next();
  if (map.size > MOST_REMEMBERED && !oldest.done) map.delete(oldest.value);
};

export function renamedSearch({ look, config = runConfig }: { look: Look; config?: RunConfig }): RenamedSearch {
  // The name that last proved each key, tried first next time, before any browse, whatever rests.
  const proved = new Map<string, string>();
  // Names that failed, by key and name, until when they rest.
  const resting = new Map<string, number>();

  async function search<T>(route: SshRoute, failure: unknown, attempt: Attempt<T>, signal: AbortSignal): Promise<Found<T> | null> {
    const kind = kindOf(failure);
    if (signal.aborted || (kind !== "unresolved" && kind !== "unknown_host") || mdnsName(route) === null) return null;
    const configOf = (of: SshRoute) =>
      Promise.resolve()
        .then(() => config(configArgs(of), signal))
        .catch(() => null);
    const output = await configOf(route);
    const plan = output === null ? null : planFor(route, kind, output);
    if (output === null || plan === null || signal.aborted) return null;
    const within = AbortSignal.any([signal, AbortSignal.timeout(LIMITS.searchMs)]);
    const trial = async (hostName: string | null): Promise<Found<T> | null> => {
      try {
        return { value: await attempt(trialOptions(hostName, plan), AbortSignal.any([within, AbortSignal.timeout(LIMITS.trialMs)])) };
      } catch (error) {
        const shown = kindOf(error);
        const rest = shown === "unknown_host" || shown === "changed_key" ? REST.wrongKeyMs : REST.otherMs;
        if (hostName !== null) remember(resting, JSON.stringify([plan.alias, hostName]), Date.now() + rest);
        return null;
      }
    };

    if (plan.kind === "numbered") {
      const worked = await trial(null);
      if (worked === null) return null;
      // Saved under the root's name only where that name leads to the same place.
      const rootOutput = await configOf({ ...route, host: plan.rootHost });
      return rootOutput !== null && savesUnderRoot(output, rootOutput, plan.root) ? { ...worked, host: plan.rootHost } : worked;
    }
    const tried = new Set<string>();
    const tryName = async (host: string, evenResting: boolean) => {
      const restsUntil = resting.get(JSON.stringify([plan.alias, host])) ?? 0;
      if (within.aborted || tried.has(host) || tried.size >= LIMITS.most || (!evenResting && restsUntil > Date.now())) return null;
      tried.add(host);
      const worked = await trial(host);
      if (worked !== null) remember(proved, plan.alias, host);
      return worked;
    };
    const last = proved.get(plan.alias);
    const first = last === undefined ? null : await tryName(last, true);
    if (first !== null) return first;
    for (const host of candidatesFor(plan.name, await look(within))) {
      const worked = await tryName(host, false);
      if (worked !== null) return worked;
    }
    return null;
  }
  return search;
}
