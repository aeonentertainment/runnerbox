// Shares one install's slots across its kinds by demand. Each kind keeps `warm` runners waiting,
// plus one for each job queued for its label in its org, up to its own `slots`, and every kind
// together stays within the pool's `slots`. Queued jobs come first: a free slot goes to a queued job
// before another kind's warm runner, and when the pool is full an idle runner beyond its kind's own
// queued jobs gives its slot up for one. Without demand, as when `runnerbox serve` can't say and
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
// After a read that fails or hangs, as while `serve` restarts or updates, the last good answer stands
// this long from when it was asked before demand counts as unknown, so a hiccup doesn't let every
// kind fill its own slots.
const LAST_GOOD_MS = 30_000;
// A kind whose slot asked this recently contends for places. A refused slot asks every second, so
// one that's stuck elsewhere, say waiting for its image, holds nothing back.
const ASKED_MS = 10_000;

// How many slots the pool has now, so quiet hours can lower it.
export type PoolSlots = () => number;

// `now` is a monotonic clock, such as performance.now, so a wall clock set back can't stop demand
// being read again or a grace from ending.
export function createPool({ slots: slotsNow, warm, kinds, demand, now }: { slots: PoolSlots; warm: number; kinds: ReadonlyArray<Kind>; demand: Demand; now: () => number }) {
  // `admitted` is when the kind last took a place, so kinds with queued jobs take turns, `asked`
  // when one of its slots last asked for one, and `pending` how many asks wait on a demand read.
  const byName = new Map(
    kinds.map((kind) => [
      kind.name,
      { kind, registered: new Map<number, number>(), busy: new Set<number>(), leaving: new Set<number>(), admitted: Number.NEGATIVE_INFINITY, asked: Number.NEGATIVE_INFINITY, pending: 0 },
    ]),
  );
  let lastGood: { at: number; waiting: ReadonlyMap<string, number> } | null = null;
  let lastRead = Number.NEGATIVE_INFINITY;
  let reading: Promise<void> | null = null;

  type Each = NonNullable<ReturnType<typeof byName.get>>;
  const state = (name: string) => {
    const each = byName.get(name);
    if (!each) throw new Error(`the pool has no kind ${name}`);
    return each;
  };
  const all = () => [...byName.values()];
  const sum = (kinds: Each[], count: (each: Each) => number) => kinds.reduce((total, each) => total + count(each), 0);
  const total = () => sum(all(), (each) => each.registered.size);
  const idle = (each: Each) => each.registered.size - each.busy.size - each.leaving.size;
  // What's queued, judged by its age when it's used, so a read that hangs can't keep it alive.
  const waiting = () => (lastGood !== null && now() - lastGood.at < LAST_GOOD_MS ? lastGood.waiting : null);
  const queued = (each: Each) => waiting()?.get(each.kind.name) ?? 0;
  // How many idle runners this kind should keep: its warm ones plus its queued jobs, or all its
  // slots when demand isn't known.
  const need = (each: Each) => (waiting() === null ? each.kind.slots : warm + queued(each));
  // How many more runners a kind could start, within its own slots, for `wanted` idle ones.
  const short = (each: Each, wanted: number) => Math.max(0, Math.min(wanted, each.kind.slots - each.registered.size));
  // Queued jobs a kind has no runner for yet. A runner that took a job within its grace still
  // counts, since the queue may not have seen the job leave.
  const uncovered = (each: Each) => {
    const recent = [...each.busy].filter((slot) => now() - (each.registered.get(slot) ?? Number.NEGATIVE_INFINITY) < ADMITTED_GRACE_MS).length;
    return short(each, queued(each) - idle(each) - recent);
  };
  // Places free now, plus those runners already leaving will free.
  const room = () => slotsNow() - total() + sum(all(), (each) => each.leaving.size);
  // The other kinds still asking for places, the only ones anything is kept for.
  const contending = (each: Each) => all().filter((other) => other !== each && (other.pending > 0 || now() - other.asked < ASKED_MS));

  const decide = (each: Each, slot: number) => {
    if (each.registered.size >= each.kind.slots) return `all ${each.kind.slots} of ${each.kind.name}'s slots have runners`;
    if (idle(each) >= need(each)) return `no job is waiting for ${each.kind.label}`;
    const slots = slotsNow();
    if (total() >= slots) return slots === 0 ? "quiet hours: the pool has no slots now" : `the pool's ${slots} slots are in use`;
    const forJob = idle(each) < queued(each);
    const first = contending(each).filter((other) => !forJob || other.admitted < each.admitted);
    if (total() + sum(first, uncovered) >= slots) return "the pool's free slots are kept for jobs queued for other kinds";
    each.registered.set(slot, now());
    each.admitted = now();
    return null;
  };

  // Starts a read at most every DEMAND_FRESH_MS, shared by every slot, and waits for it.
  const refresh = async () => {
    if (reading === null && now() - lastRead >= DEMAND_FRESH_MS) {
      const askedAt = now();
      lastRead = askedAt;
      reading = demand()
        .catch(() => null)
        .then((answer) => {
          if (answer !== null) lastGood = { at: askedAt, waiting: answer };
        })
        .finally(() => {
          reading = null;
        });
    }
    await reading;
  };

  return {
    // Why this slot can't register a runner yet, or null once it has taken a place in the pool. A
    // slot asking for a warm runner leaves free places to other kinds' queued jobs, and one asking
    // for a queued job leaves them to kinds with queued jobs that took a place less recently.
    admit: async (kind: string, slot: number): Promise<string | null> => {
      const each = state(kind);
      // An ask still waiting on a slow read contends all the while, until it's decided.
      each.pending++;
      try {
        await refresh();
        return decide(each, slot);
      } finally {
        each.pending--;
        each.asked = now();
      }
    },
    // The slot's runner took a job, even one it was leaving, since GitHub then refuses to remove it.
    started: (kind: string, slot: number) => {
      const each = state(kind);
      each.leaving.delete(slot);
      each.busy.add(slot);
    },
    // A runner `surplus` let go that couldn't be removed keeps its place, so it no longer counts
    // as freeing one.
    kept: (kind: string, slot: number) => void state(kind).leaving.delete(slot),
    // The slot's runner ended or was removed.
    leave: (kind: string, slot: number) => {
      const each = state(kind);
      // A slot that leaves asks again within seconds, so its kind still contends meanwhile.
      each.asked = now();
      each.registered.delete(slot);
      each.busy.delete(slot);
      each.leaving.delete(slot);
    },
    // Whether this slot's idle runner, or its slot still waiting to start one, should give its place
    // up: because quiet hours left the pool with fewer slots than runners, or, once past its grace,
    // to other kinds whose queued jobs or warm runners the places already freeing don't cover.
    // Warm runners give way to queued jobs, but only spare ones to warm ones. A yes counts the
    // runner as leaving at once, so the next one asked sees its place as freeing.
    surplus: (kind: string, slot: number) => {
      const each = state(kind);
      const admittedAt = each.registered.get(slot);
      if (admittedAt === undefined || each.busy.has(slot) || each.leaving.has(slot)) return false;
      const over = room() < 0;
      if (!over) {
        if (now() - admittedAt < ADMITTED_GRACE_MS) return false;
        const others = contending(each);
        const forJobs = idle(each) > queued(each) && sum(others, uncovered) > room();
        const forWarm = idle(each) > need(each) && sum(others, (other) => short(other, need(other) - idle(other))) > room();
        if (!forJobs && !forWarm) return false;
      }
      each.leaving.add(slot);
      return true;
    },
  };
}

export type Pool = ReturnType<typeof createPool>;
