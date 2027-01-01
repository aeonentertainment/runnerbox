import { readSshRefusal, type SshRoute } from "@runnerbox/client-runtime";
import { type RunConfig, runConfig } from "../localNetwork/sshTarget.ts";
import type { Look } from "../network/shortLook.ts";
import { configArgs } from "./command.ts";
import { candidatesFor, planFor, trialOptions } from "./renamedPlan.ts";

// After ssh fails for a route, tries it again as the same machine under another name, as
// `renamedPlan` allows. `attempt` runs the same ssh with extra options and rejects when it fails;
// its signal stops it while it runs. What proves the machine is ssh's own host key check, before
// any key, code or command output is sent, so a name that fails it gets nothing.

export type Attempt<T> = (extra: ReadonlyArray<string>, signal: AbortSignal) => Promise<T>;
// What a try that worked gave, and for a numbered name, the host to save the route under.
export type Found<T> = { readonly value: T; readonly host?: string };
export type RenamedSearch = <T>(route: SshRoute, failure: unknown, attempt: Attempt<T>, signal: AbortSignal) => Promise<Found<T> | null>;

// The most names one search tries, how long each and the whole search may take, and how long a name
// that showed another key isn't tried again for the same key.
const LIMITS = { most: 4, trialMs: 15_000, searchMs: 30_000, refusedMs: 10 * 60_000 };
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
  // The name that last proved each key, tried first next time, before any browse.
  const proved = new Map<string, string>();
  // Names that answered with another key, by key and name, until when they're skipped.
  const refused = new Map<string, number>();

  async function search<T>(route: SshRoute, failure: unknown, attempt: Attempt<T>, signal: AbortSignal): Promise<Found<T> | null> {
    const kind = kindOf(failure);
    if (signal.aborted || (kind !== "unresolved" && kind !== "unknown_host")) return null;
    const output = await Promise.resolve()
      .then(() => config(configArgs(route), signal))
      .catch(() => null);
    const plan = output === null ? null : planFor(route, kind, output);
    if (plan === null || signal.aborted) return null;
    const within = AbortSignal.any([signal, AbortSignal.timeout(LIMITS.searchMs)]);
    const trial = async (hostName: string | null): Promise<Found<T> | null> => {
      try {
        return { value: await attempt(trialOptions(hostName, plan.alias), AbortSignal.any([within, AbortSignal.timeout(LIMITS.trialMs)])) };
      } catch (error) {
        const shown = kindOf(error);
        if (hostName !== null && (shown === "unknown_host" || shown === "changed_key")) remember(refused, JSON.stringify([plan.alias, hostName]), Date.now() + LIMITS.refusedMs);
        return null;
      }
    };

    if (plan.kind === "numbered") {
      const worked = await trial(null);
      return worked === null ? null : { ...worked, host: plan.host };
    }
    const tried = new Set<string>();
    const tryName = async (host: string) => {
      const skipUntil = refused.get(JSON.stringify([plan.alias, host])) ?? 0;
      if (within.aborted || tried.has(host) || tried.size >= LIMITS.most || skipUntil > Date.now()) return null;
      tried.add(host);
      const worked = await trial(host);
      if (worked !== null) remember(proved, plan.alias, host);
      return worked;
    };
    const last = proved.get(plan.alias);
    const first = last === undefined ? null : await tryName(last);
    if (first !== null) return first;
    for (const host of candidatesFor(plan.name, await look(within))) {
      const worked = await tryName(host);
      if (worked !== null) return worked;
    }
    return null;
  }
  return search;
}
