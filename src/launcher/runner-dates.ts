import { latestRunner } from "../github/latest-runner.ts";
import type { Registrar } from "../registrar/registrar.ts";
import { every } from "./every.ts";
import type { SlotState } from "./slot-state.ts";

const DAY_MS = 86_400_000;
const CHECK_MS = 10 * 60_000;

// Once a day for each kind's runner version, asks GitHub when it stops sending that version jobs,
// through the kind's own registrar, so with the token it registers with or `serve`'s App, and reads
// the newest runner release. Both go into the state file for the app; the token never does. A
// version is looked at once for each scope, whichever kinds share it, and one GitHub can't answer
// is asked again at the next check.
type Dates = {
  slotState: Pick<SlotState, "runnerVersion" | "runnerEnd" | "newestRunner">;
  kinds: ReadonlyArray<{ name: string; org?: string | undefined }>;
  registrarAt: (index: number) => Pick<Registrar, "runnerEnd">;
  latest?: typeof latestRunner;
  now?: () => number;
};

// One look, for `startRunnerDates` to repeat: what's a day old or missing is asked again.
export function runnerDates({ slotState, kinds, registrarAt, latest = latestRunner, now: clock = Date.now }: Dates) {
  const asked = new Map<string, { at: number; endsAt: string | null }>();
  let newestAt = 0;
  const warned = new Set<string>();
  return async () => {
    const now = clock();
    if (now - newestAt >= DAY_MS) {
      const newest = await latest().catch(() => null);
      if (newest !== null) {
        slotState.newestRunner(newest);
        newestAt = now;
      }
    }
    for (const [index, kind] of kinds.entries()) {
      const version = slotState.runnerVersion(kind.name);
      if (version === null) continue;
      const key = `${kind.org ?? ""}\0${version}`;
      const known = asked.get(key);
      // A kind sharing the scope takes the answer as it was asked, with when it was asked.
      if (known !== undefined && now - known.at < DAY_MS) {
        slotState.runnerEnd(kind.name, { version, endsAt: known.endsAt, checkedAt: new Date(known.at).toISOString() });
        continue;
      }
      try {
        const endsAt = await registrarAt(index).runnerEnd(version);
        asked.set(key, { at: now, endsAt });
        warned.delete(key);
        slotState.runnerEnd(kind.name, { version, endsAt, checkedAt: new Date(now).toISOString() });
      } catch (error) {
        if (!warned.has(key)) console.log(`${kind.name}: couldn't ask GitHub when runner ${version} stops getting jobs: ${error instanceof Error ? error.message : error}`);
        warned.add(key);
      }
    }
  };
}

export function startRunnerDates(dates: Dates) {
  const check = runnerDates(dates);
  void check();
  every(CHECK_MS, check);
}
