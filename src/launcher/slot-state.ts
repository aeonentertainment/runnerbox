import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { type } from "arktype";
import serverPackage from "../../apps/server/package.json" with { type: "json" };
import type { Tool } from "../image/tool-probe.ts";

// What each slot of a running `up` is doing now, kept in `<install>/state.json` so a reader such as
// `runnerbox serve` can show it live. Unlike the event log, it says what's happening, not what
// finished. See docs/analytics.md.

export const SLOT_PHASES = ["waiting", "minting", "registered", "busy", "backoff", "stopped"] as const;
export type SlotPhase = (typeof SLOT_PHASES)[number];

const Slot = type({
  slot: "number",
  phase: type.enumerated(...SLOT_PHASES),
  since: "string",
  runner: "string | null",
  detail: "string | null",
  // The job the runner said it took. A file from an older `up` doesn't have it.
  "job?": "string | null",
});

// The memory, in MiB, the host and the VM must each have available before a slot registers. `vmMiB`
// is 0 when there's no VM to check.
const Floor = type({ hostMiB: "number", vmMiB: "number" });
type Floor = typeof Floor.infer;

// One of runnerbox's base images, as `up` last found it in the VM.
const BaseState = type({ name: "string", status: "'current' | 'building' | 'waiting' | 'failed' | 'not_ours' | 'other_install' | 'not_kept'", since: "string" });

export const SlotStateFile = type({
  v: "1",
  install: "string",
  pid: "number",
  startedAt: "string",
  updatedAt: "string",
  stopping: "boolean",
  // The install's floor, which every kind without its own waits for. A file from an older `up`
  // doesn't say.
  "memoryFloor?": Floor,
  // runnerbox-base, and the images on it the kinds use. A file from an older `up`, or a host install, has none.
  "bases?": BaseState.array(),
  // The runnerbox release this `up` runs. A file from an older `up` doesn't say.
  "version?": "string",
  // The newest GitHub Actions runner release, as `up` last read it. A file from an older `up` doesn't say.
  "newestRunner?": { version: "string", releasedAt: "string", checkedAt: "string" },
  kinds: type({
    name: "string",
    label: "string",
    image: "string | null",
    building: "string | null",
    // What's known about the current image. A file from an older `up` has none of these.
    "buildingSince?": "string | null",
    "buildFailedAt?": "string | null",
    "rebuildDays?": "number | null",
    "builtAt?": "string | null",
    "tools?": type({ name: "string", version: "string | null", "pinned?": "string" }).array().or("null"),
    // When GitHub stops sending jobs to this kind's runner version, by its own schedule, null when
    // it has set no date, and when that was asked. A file from an older `up` doesn't say.
    "runnerEnd?": { version: "string", endsAt: "string | null", checkedAt: "string" },
    // Where its jobs run, which says whether they're sampled: only containers in the install's VM
    // are. A file from an older `up` doesn't say.
    "runsIn?": "'container' | 'job_vm' | 'host'",
    // Whether each job gets its own Docker daemon. A file from an older `up` doesn't say.
    "docker?": "boolean",
    // The kind's own floor, only when it sets one.
    "memoryFloor?": Floor,
    slots: Slot.array(),
  }).array(),
});
export type SlotStateFile = typeof SlotStateFile.infer;

export type RunsIn = "container" | "job_vm" | "host";
type Kind = { name: string; label: string; slots: number; image?: string | { rebuildDays?: number }; runsIn?: RunsIn; docker?: boolean; memoryFloor?: Floor };

// Keeps the file in step with every report. Writes go to a temporary file renamed over the old,
// so a reader never sees half of one, and reports that arrive mid-write are folded into the next.
// `memoryFloor` is the install's, which kinds without their own wait for.
export function createSlotState(path: string, install: string, kinds: readonly Kind[], now: () => number = Date.now, memoryFloor?: Floor) {
  const iso = () => new Date(now()).toISOString();
  const state: SlotStateFile = {
    v: 1,
    install,
    pid: process.pid,
    startedAt: iso(),
    updatedAt: iso(),
    stopping: false,
    version: serverPackage.version,
    ...(memoryFloor ? { memoryFloor } : {}),
    kinds: kinds.map(({ name, label, slots, image, runsIn, docker, memoryFloor: ownFloor }) => ({
      name,
      label,
      image: null,
      building: null,
      buildingSince: null,
      buildFailedAt: null,
      rebuildDays: typeof image === "object" ? (image.rebuildDays ?? null) : null,
      builtAt: null,
      tools: null,
      ...(runsIn ? { runsIn } : {}),
      docker: docker === true,
      ...(ownFloor ? { memoryFloor: ownFloor } : {}),
      slots: Array.from({ length: slots }, (_, index) => ({ slot: index + 1, phase: "minting" as const, since: iso(), runner: null, detail: null, job: null })),
    })),
  };
  let writing: Promise<void> | null = null;
  let dirty = false;

  async function write() {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    while (dirty) {
      dirty = false;
      state.updatedAt = iso();
      await writeFile(`${path}.tmp`, `${JSON.stringify(state)}\n`, { mode: 0o600 });
      await rename(`${path}.tmp`, path);
    }
  }

  // Resolves once the file holds every change made before the call.
  function flush() {
    dirty = true;
    writing ??= write()
      .catch((error: unknown) => console.error(`Couldn't write ${path}: ${error instanceof Error ? error.message : error}`))
      .finally(() => {
        writing = null;
      });
    return writing;
  }

  const kindNamed = (name: string) => state.kinds.find((kind) => kind.name === name);

  return {
    path,
    // Moves a slot to `phase`. `since` changes only when the phase or runner does. A report that
    // changes nothing isn't written, since a spare slot repeats its own every second; the heartbeat
    // keeps `updatedAt` fresh. Resolves once the file holds the report.
    slot(kindName: string, slot: number, phase: SlotPhase, { runner = null, detail = null }: { runner?: string | null; detail?: string | null } = {}) {
      const entry = kindNamed(kindName)?.slots.find((candidate) => candidate.slot === slot);
      // A job belongs to one runner, and only while it's busy.
      const job = phase === "busy" && entry?.runner === runner ? (entry.job ?? null) : null;
      if (!entry || (entry.phase === phase && entry.runner === runner && entry.detail === detail && (entry.job ?? null) === job)) return writing ?? Promise.resolve();
      if (entry.phase !== phase || entry.runner !== runner) entry.since = iso();
      Object.assign(entry, { phase, runner, detail, job });
      return flush();
    },
    // The slot's runner said it took `job`, so it's busy from now, whatever `up` had guessed.
    job(kindName: string, slot: number, job: string) {
      const entry = kindNamed(kindName)?.slots.find((candidate) => candidate.slot === slot);
      if (!entry || entry.runner === null) return;
      if (entry.phase !== "busy") Object.assign(entry, { phase: "busy", since: iso() });
      entry.job = job;
      void flush();
    },
    image(kindName: string, image: string | null, building: string | null) {
      const kind = kindNamed(kindName);
      if (!kind) return;
      // A new tag's facts aren't known until it's probed.
      if (image !== kind.image) Object.assign(kind, { builtAt: null, tools: null });
      const buildingSince = building === null ? null : building === kind.building ? kind.buildingSince : iso();
      Object.assign(kind, { image, building, buildingSince });
      void flush();
    },
    // How the last build ended. A failure stays until a build succeeds, while the old image serves.
    built(kindName: string, ok: boolean) {
      const kind = kindNamed(kindName);
      if (!kind) return;
      kind.buildFailedAt = ok ? null : iso();
      void flush();
    },
    // What the probe found in `image`, if it's still the current one.
    probed(kindName: string, image: string, facts: { builtAt: string | null; tools: Tool[] | null }) {
      const kind = kindNamed(kindName);
      if (!kind || kind.image !== image) return;
      Object.assign(kind, facts);
      void flush();
    },
    // Where one of runnerbox's bases stands. `since` changes only with the status.
    base(name: string, status: typeof BaseState.infer.status) {
      const bases = (state.bases ??= []);
      const entry = bases.find((each) => each.name === name);
      if (entry?.status === status) return;
      if (entry) Object.assign(entry, { status, since: iso() });
      else bases.push({ name, status, since: iso() });
      void flush();
    },
    // The runner version a kind's image or host install has, as its tools say, or null.
    runnerVersion(kindName: string) {
      return kindNamed(kindName)?.tools?.find((tool) => tool.name === "runner")?.version ?? null;
    },
    // When GitHub stops sending jobs to a kind's runner version, as asked at `checkedAt`. An answer
    // the file already holds isn't written again.
    runnerEnd(kindName: string, end: { version: string; endsAt: string | null; checkedAt: string }) {
      const kind = kindNamed(kindName);
      if (!kind) return;
      const held = kind.runnerEnd;
      if (held?.version === end.version && held.endsAt === end.endsAt && held.checkedAt === end.checkedAt) return;
      kind.runnerEnd = end;
      void flush();
    },
    newestRunner(newest: { version: string; releasedAt: string }) {
      state.newestRunner = { ...newest, checkedAt: iso() };
      void flush();
    },
    // A host install has no image: its tools are what setup installed for it.
    installed(kindName: string, tools: Tool[]) {
      const kind = kindNamed(kindName);
      if (!kind) return;
      kind.tools = tools;
      void flush();
    },
    stopping() {
      state.stopping = true;
      return flush();
    },
    // Rewrites `updatedAt` with nothing else changed, so a reader can tell a quiet `up` from one
    // that died without stopping its slots.
    heartbeat: flush,
    flush,
  };
}

export type SlotState = ReturnType<typeof createSlotState>;

// Every install's state file under `dir`. A missing or unreadable file is skipped: `up` may not
// have run there, or may be renaming it this instant.
export async function readSlotStates(dir: string) {
  const installs = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const states: SlotStateFile[] = [];
  for (const install of installs.filter((entry) => entry.isDirectory())) {
    const text = await readFile(join(dir, install.name, "state.json"), "utf8").catch(() => "");
    if (!text) continue;
    try {
      const parsed = SlotStateFile(JSON.parse(text));
      if (!(parsed instanceof type.errors)) states.push(parsed);
    } catch {}
  }
  return states;
}
