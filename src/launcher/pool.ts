// Shares one install's slots across its kinds by demand. Each kind keeps `warm` runners waiting,
// plus one for each job queued for its label in its org, up to its own `slots`, and every kind together stays
// within the pool's `slots`. When the pool is full and another kind needs a slot, an idle runner
// beyond its kind's need gives its slot up, and a queued job outranks another kind's warm runners.
// Without demand, as when `runnerbox serve` can't say and
// hasn't for LAST_GOOD_MS, every kind may fill its own slots, so CI never drops to the warm runners
// alone.

type Kind = { name: string; label: string; slots: number };
// Jobs GitHub has queued for each kind, by name, or null when that isn't known.
export type Demand = () => Promise<ReadonlyMap<string, number> | null>;

// Short, so a job queued for a label reaches a slot within seconds of `serve` seeing it.
const DEMAND_FRESH_MS = 2_000;
// A runner admitted this recently isn't given up to another kind. Registering, starting its
// container and GitHub handing it a job take seconds, and `serve`'s runner queue sees the job leave
// only at its next look, every 20 seconds (QueueConfig.ts in apps/server), so demand read this
// often can briefly miss the job a runner was admitted for. It's that poll plus a runner's start,
// so it grows if the poll slows. Quiet hours don't wait for it.
const ADMITTED_GRACE_MS = 30_000;
// After a read that fails, as while `serve` restarts or updates, the last good answer stands this
// long before demand counts as unknown, so a hiccup doesn't let every kind fill its own slots.
const LAST_GOOD_MS = 30_000;

// How many slots the pool has now, so quiet hours can lower it.
export type PoolSlots = () => number;
// What a kind the full pool keeps waiting is asking for: a runner for a queued job, or a warm one.
type Asking = "job" | "warm" | null;

// `now` is a monotonic clock, such as performance.now, so a wall clock set back can't stop demand
// being read again or a grace from ending.
export function createPool({ slots: slotsNow, warm, kinds, demand, now }: { slots: PoolSlots; warm: number; kinds: ReadonlyArray<Kind>; demand: Demand; now: () => number }) {
  const byName = new Map(
    kinds.map((kind) => [kind.name, { kind, registered: new Map<number, number>(), busy: new Set<number>(), leaving: new Set<number>(), asking: null as Asking }]),
  );
  let known: { at: number; waiting: ReadonlyMap<string, number> | null } = { at: Number.NEGATIVE_INFINITY, waiting: null };
  let lastGood: { at: number; waiting: ReadonlyMap<string, number> } | null = null;
  let reading: Promise<void> | null = null;

  const state = (name: string) => {
    const each = byName.get(name);
    if (!each) throw new Error(`the pool has no kind ${name}`);
    return each;
  };
  const total = () => [...byName.values()].reduce((sum, each) => sum + each.registered.size, 0);
  const idle = (each: ReturnType<typeof state>) => each.registered.size - each.busy.size - each.leaving.size;
  const queued = (each: ReturnType<typeof state>) => known.waiting?.get(each.kind.name) ?? 0;
  // How many idle runners this kind should keep: its warm ones plus its queued jobs, or all its
  // slots when demand isn't known.
  const need = (each: ReturnType<typeof state>) => (known.waiting === null ? each.kind.slots : warm + queued(each));

  // Reads demand at most every DEMAND_FRESH_MS, shared by every slot. A failed read keeps the last
  // good answer for LAST_GOOD_MS, then is unknown.
  const refresh = async () => {
    if (now() - known.at < DEMAND_FRESH_MS) return;
    reading ??= demand()
      .catch(() => null)
      .then((waiting) => {
        if (waiting !== null) lastGood = { at: now(), waiting };
        const held = lastGood !== null && now() - lastGood.at < LAST_GOOD_MS ? lastGood.waiting : null;
        known = { at: now(), waiting: waiting ?? held };
      })
      .finally(() => {
        reading = null;
      });
    await reading;
  };

  return {
    // Why this slot can't register a runner yet, or null once it has taken a place in the pool.
    admit: async (kind: string, slot: number): Promise<string | null> => {
      await refresh();
      const each = state(kind);
      if (each.registered.size >= each.kind.slots) return `all ${each.kind.slots} of ${kind}'s slots have runners`;
      if (idle(each) >= need(each)) {
        each.asking = null;
        return `no job is waiting for ${each.kind.label}`;
      }
      const slots = slotsNow();
      if (total() >= slots) {
        each.asking = idle(each) < queued(each) ? "job" : "warm";
        return slots === 0 ? "quiet hours: the pool has no slots now" : `the pool's ${slots} slots are in use`;
      }
      each.asking = null;
      each.registered.set(slot, now());
      return null;
    },
    // The slot's runner took a job, even one it was leaving, since GitHub then refuses to remove it.
    started: (kind: string, slot: number) => {
      const each = state(kind);
      each.leaving.delete(slot);
      each.busy.add(slot);
    },
    // The slot's runner ended or was removed.
    leave: (kind: string, slot: number) => {
      const each = state(kind);
      each.registered.delete(slot);
      each.busy.delete(slot);
      each.leaving.delete(slot);
    },
    // Whether this slot's idle runner should give its place up: to a kind the full pool keeps
    // waiting, once it's past its grace, or because quiet hours left the pool with fewer slots than
    // runners. Warm runners give way to another kind's queued job, but not to its warm ones. A yes
    // counts the runner as leaving at once, so a second idle one of its kind stays.
    surplus: (kind: string, slot: number) => {
      const each = state(kind);
      const admittedAt = each.registered.get(slot);
      if (admittedAt === undefined || each.busy.has(slot) || each.leaving.has(slot)) return false;
      const slots = slotsNow();
      const over = total() - [...byName.values()].reduce((sum, other) => sum + other.leaving.size, 0) > slots;
      const others = [...byName.values()].filter((other) => other !== each);
      const keeps = others.some((other) => other.asking === "job") ? queued(each) : others.some((other) => other.asking === "warm") ? need(each) : Number.POSITIVE_INFINITY;
      const yields = now() - admittedAt >= ADMITTED_GRACE_MS && idle(each) > keeps && total() >= slots;
      if (!over && !yields) return false;
      each.leaving.add(slot);
      return true;
    },
  };
}

export type Pool = ReturnType<typeof createPool>;
