import { randomUUID } from "node:crypto";
import { access, link, mkdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { type } from "arktype";
import type { JobRecord } from "./job-record.ts";

// One sync of a job log at a time, across processes: `report`, its timer, `open` and `serve` may all
// sync the same repo. The lock is a file beside the log holding the holder's pid and start time.
// One left by a process that died, or held past MAX_HOLD_MS (a reused pid), is taken over (takeOver).
//
// Beside it, `<log>.read.json` says what was read in full: every run from `since` to `through`,
// newest first with none skipped, as a sync reports it (`newestRead`, `readSince`). Only the
// holder writes it, as it lets go, and only for what it read; a sync stopped early claims just the
// runs it read without a gap. `by` says who chose the repository: `cli` for `report` and `open`,
// which a person ran for it, or `app` for `serve` reading one its GitHub App is installed on.
//
// The mark's format, which other readers rely on and this is the one place it's written down:
//   {"v":1,"since":"<ISO time>","through":"<ISO time>","by":"cli"|"app","private":true|false}
// `private` is optional: whether the repository is private, as the last read that listed a run saw.
// `v` goes up if the shape changes in a way a reader of 1 can't take; a mark that doesn't read, or
// whose log is gone, counts as none.

const MAX_HOLD_MS = 12 * 3_600_000;
const POLL_MS = 1_000;
const TAKEOVER_MS = 10_000;

export const ReadMark = type({ v: "1", since: "string", through: "string", by: "'cli' | 'app'", "private?": "boolean" });
export type ReadMark = typeof ReadMark.infer;
// `private` is whether the repository is, when the read saw a run that said.
export type Covered = { since: string; through: string; private?: boolean };
// `guard` wraps the log's store so an append never brings back a log someone deleted while it was
// read; that append throws LogDeleted instead.
export type SyncLock = {
  guard<S extends { append(records: readonly JobRecord[]): Promise<void> }>(store: S): S;
  release(covered: Covered | null, by: ReadMark["by"]): Promise<void>;
};

export class LogDeleted extends Error {
  constructor() {
    super("Its job log was deleted while it was being read, so it's left deleted.");
  }
}
export type Holder = { pid: number; since: number };

export const lockPath = (logPath: string) => `${logPath}.lock`;
export const markPath = (logPath: string) => `${logPath}.read.json`;

// The live holder of a log's lock, or null when no one holds it.
export async function lockHolder(logPath: string, now = Date.now()) {
  const text = await readFile(lockPath(logPath), "utf8").catch(() => null);
  return text === null ? null : liveHolder(text, now);
}

function liveHolder(text: string, now: number): Holder | null {
  const [pid = Number.NaN, since = Number.NaN] = text.trim().split(" ").map(Number);
  return Number.isInteger(pid) && Number.isFinite(since) && now - since <= MAX_HOLD_MS && alive(pid) ? { pid, since } : null;
}

// What the log's syncs have read in full, or null when none has said. A mark whose log is gone, as
// when someone deleted it to rebuild it, says nothing.
export async function readMark(logPath: string) {
  if (!(await exists(logPath))) return null;
  const text = await readFile(markPath(logPath), "utf8").catch(() => null);
  if (text === null) return null;
  try {
    const mark = ReadMark(JSON.parse(text));
    return mark instanceof type.errors ? null : mark;
  } catch {
    return null;
  }
}

// What a sync that read `covered` leaves: one span with what was read before when the two meet,
// else the newer alone, since a gap between them was never read. Once a person chose the
// repository, it stays theirs.
export function markAfter(previous: ReadMark | null, covered: Covered, by: ReadMark["by"]): ReadMark {
  const chosenBy = previous?.by === "cli" ? "cli" : by;
  const visibility = covered.private ?? previous?.private;
  const seen = visibility === undefined ? {} : { private: visibility };
  if (previous === null || Date.parse(covered.since) > Date.parse(previous.through)) return { v: 1, since: covered.since, through: covered.through, by: chosenBy, ...seen };
  const since = Date.parse(previous.since) < Date.parse(covered.since) ? previous.since : covered.since;
  const through = Date.parse(previous.through) > Date.parse(covered.through) ? previous.through : covered.through;
  return { v: 1, since, through, by: chosenBy, ...seen };
}

// Takes the lock, or returns null when another process holds it.
export async function tryAcquireSyncLock(logPath: string): Promise<SyncLock | null> {
  await mkdir(dirname(logPath), { recursive: true, mode: 0o700 });
  const path = lockPath(logPath);
  const mine = `${process.pid} ${Date.now()} ${randomUUID()}`;
  for (;;) {
    if (await place(path, mine)) {
      // Whether the log must still be there: it was when the lock was taken, or a job went in since.
      const state = { mustExist: await exists(logPath) };
      // A mark left beside a log someone deleted would join this read's to history no log holds.
      if (!state.mustExist) await unlink(markPath(logPath)).catch(() => undefined);
      return {
        guard: (store) => ({
          ...store,
          append: async (records) => {
            if (records.length === 0) return;
            if (state.mustExist && !(await exists(logPath))) throw new LogDeleted();
            await store.append(records);
            state.mustExist = true;
          },
        }),
        release: (covered, by) => release(logPath, mine, covered, by, state.mustExist),
      };
    }
    const seen = await readFile(path, "utf8").catch(() => null);
    if (seen === null) continue;
    if (liveHolder(seen, Date.now()) !== null) return null;
    await takeOver(path);
  }
}

// Waits for the log's lock while another process holds it, calling `onWait` once with that holder.
// Gives null instead once `deadline` (epoch ms) passes or `signal` aborts.
export async function waitForSyncLock(logPath: string, onWait: (holder: Holder) => void, { deadline = Number.POSITIVE_INFINITY, signal }: { deadline?: number; signal?: AbortSignal } = {}) {
  let told = false;
  for (;;) {
    const lock = await tryAcquireSyncLock(logPath);
    if (lock !== null) return lock;
    if (signal?.aborted || Date.now() >= deadline) return null;
    const holder = await lockHolder(logPath);
    if (holder !== null && !told) onWait(holder);
    told ||= holder !== null;
    await sleep(Math.max(1, Math.min(POLL_MS, deadline - Date.now())), undefined, { signal }).catch(() => undefined);
  }
}

// Runs `work` holding the log's lock, waiting for it as waitForSyncLock does, or gives null when
// the wait ended first. `work` gets the lock's guard for its store, and says what it read in full,
// which is marked as it lets go.
export async function whileSyncLocked<T>(
  logPath: string,
  onWait: (holder: Holder) => void,
  work: (guard: SyncLock["guard"]) => Promise<{ result: T; covered: Covered | null }>,
  wait: { deadline?: number; signal?: AbortSignal } = {},
) {
  const lock = await waitForSyncLock(logPath, onWait, wait);
  if (lock === null) return null;
  let covered: Covered | null = null;
  try {
    const done = await work(lock.guard);
    covered = done.covered;
    return { result: done.result };
  } finally {
    await lock.release(covered, "cli");
  }
}

// Writes the lock whole beside it, then links it into place, which fails if a lock is there. So a
// lock is never seen half written.
async function place(path: string, content: string) {
  const draft = `${path}.${randomUUID()}`;
  await writeFile(draft, content, { mode: 0o600 });
  try {
    await link(draft, path);
    return true;
  } catch (error) {
    if (isCode(error, "EEXIST")) return false;
    throw error;
  } finally {
    await unlink(draft).catch(() => undefined);
  }
}

// Removes a stale lock, holding `<lock>.takeover` while it judges and removes it. Only a holder of
// that guard ever removes a lock, and only one it reads as stale while holding it, so a lock another
// process placed is never taken away. The guard lives for a moment; one older than TAKEOVER_MS was
// left by a process that died holding it.
async function takeOver(path: string) {
  const guard = `${path}.takeover`;
  if (!(await place(guard, `${process.pid} ${Date.now()}`))) {
    const info = await stat(guard).catch(() => null);
    if (info !== null && Date.now() - info.mtimeMs > TAKEOVER_MS) await unlink(guard).catch(() => undefined);
    await sleep(5);
    return;
  }
  try {
    const seen = await readFile(path, "utf8").catch(() => null);
    if (seen !== null && liveHolder(seen, Date.now()) === null) await unlink(path).catch(() => undefined);
  } finally {
    await unlink(guard).catch(() => undefined);
  }
}

// Marks what was read, then lets go of the lock whatever the marking did. A log deleted while it
// was read takes its mark with it, so the next sync reads it again from the start. A read that
// found no job leaves an empty log, so its mark has a log beside it.
async function release(logPath: string, mine: string, covered: Covered | null, by: ReadMark["by"], mustExist: boolean) {
  try {
    const logThere = await exists(logPath);
    if (!logThere && mustExist) await unlink(markPath(logPath)).catch(() => undefined);
    else if (covered !== null) {
      if (!logThere) await writeFile(logPath, "", { mode: 0o600, flag: "a" });
      const mark = markAfter(await readMark(logPath), covered, by);
      const draft = `${markPath(logPath)}.${randomUUID()}`;
      await writeFile(draft, JSON.stringify(mark), { mode: 0o600 });
      await rename(draft, markPath(logPath));
    }
  } finally {
    // Only this process's own lock is removed, never one taken over after it went stale.
    const held = await readFile(lockPath(logPath), "utf8").catch(() => null);
    if (held === mine) await unlink(lockPath(logPath)).catch(() => undefined);
  }
}

const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );

const isCode = (error: unknown, code: string) => error instanceof Error && "code" in error && error.code === code;

function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: it exists, under another user.
    return isCode(error, "EPERM");
  }
}
