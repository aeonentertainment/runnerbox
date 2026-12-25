import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createJobLog } from "./job-log.ts";
import type { JobRecord } from "./job-record.ts";
import { LogDeleted, lockHolder, lockPath, markAfter, markPath, readMark, tryAcquireSyncLock, whileSyncLocked } from "./sync-lock.ts";

const logIn = async () => join(await mkdtemp(join(tmpdir(), "sync-lock-")), "owner__name.ndjson");
const exists = (path: string) => access(path).then(() => true, () => false);
const deadPid = () => spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" }).stdout;
const record = { v: 1, repo: "owner/name", workflow: "ci", job: "test", jobId: 1, runId: 1, attempt: 1, branch: "main", conclusion: "success", runner: "box", labels: [], createdAt: "2026-12-24T00:00:00Z", startedAt: null, completedAt: null, steps: [] } satisfies JobRecord;
const covered = { since: "2026-12-18T00:00:00.000Z", through: "2026-12-25T00:00:00.000Z" };

test("a second sync can't take a held lock until it's released", async () => {
  const log = await logIn();
  const first = await tryAcquireSyncLock(log);
  assert.ok(first);
  assert.equal(await tryAcquireSyncLock(log), null);
  assert.equal((await lockHolder(log))?.pid, process.pid);
  await first.release(null, "cli");
  assert.equal(await lockHolder(log), null);
  assert.ok(await tryAcquireSyncLock(log));
});

test("a stale lock is taken over by exactly one of the syncs that find it", async () => {
  for (let round = 0; round < 20; round++) {
    const log = await logIn();
    await writeFile(lockPath(log), `${deadPid()} ${Date.now()}`);
    const locks = await Promise.all(Array.from({ length: 4 }, () => tryAcquireSyncLock(log)));
    assert.equal(locks.filter((lock) => lock !== null).length, 1, `round ${round}`);
    assert.match(await readFile(lockPath(log), "utf8"), new RegExp(`^${process.pid} `));
  }
});

test("a waiting sync is told who holds the lock, and runs once it's released", async () => {
  const log = await logIn();
  const first = await tryAcquireSyncLock(log);
  assert.ok(first);
  const told: number[] = [];
  setTimeout(() => void first.release(null, "cli"), 50);
  assert.deepEqual(await whileSyncLocked(log, (holder) => told.push(holder.pid), async () => ({ result: "ran", covered: null })), { result: "ran" });
  assert.deepEqual(told, [process.pid]);
  assert.equal(await lockHolder(log), null);
});

test("a wait for the lock gives up at its deadline, or when it's aborted, without running", async () => {
  const log = await logIn();
  const held = await tryAcquireSyncLock(log);
  assert.ok(held);
  let ran = false;
  const work = async () => ((ran = true), { result: 0, covered: null });
  const startedAt = Date.now();
  assert.equal(await whileSyncLocked(log, () => undefined, work, { deadline: Date.now() + 200 }), null);
  assert.ok(Date.now() - startedAt < 2000);
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 50);
  assert.equal(await whileSyncLocked(log, () => undefined, work, { signal: controller.signal }), null);
  assert.equal(ran, false);
  await held.release(null, "cli");
});

test("a sync that finds no log drops the mark left beside it, so new jobs never join an old read", async () => {
  const log = await logIn();
  await whileSyncLocked(log, () => undefined, async () => ({ result: 0, covered: { since: "2026-12-01T00:00:00.000Z", through: "2026-12-10T00:00:00.000Z" } }));
  await rm(log);
  await whileSyncLocked(log, () => undefined, async (guard) => (await guard(createJobLog(log)).append([record]), { result: 0, covered }));
  assert.deepEqual(await readMark(log), { v: 1, ...covered, by: "cli" });
});

test("only what a sync read in full is marked, and a failed one marks nothing and still lets go", async () => {
  const log = await logIn();
  await assert.rejects(whileSyncLocked(log, () => undefined, () => Promise.reject(new Error("GitHub said no"))));
  assert.equal(await readMark(log), null);
  assert.equal(await lockHolder(log), null);
  await whileSyncLocked(log, () => undefined, async () => ({ result: 0, covered }));
  assert.deepEqual(await readMark(log), { v: 1, ...covered, by: "cli" });
  // A read that found no job leaves an empty log beside its mark.
  assert.equal((await stat(log)).size, 0);
});

test("marking that fails still lets go of the lock", async () => {
  const log = await logIn();
  await writeFile(log, "");
  // A directory where the mark goes, so it can't be replaced.
  await mkdir(markPath(log));
  await assert.rejects(whileSyncLocked(log, () => undefined, async () => ({ result: 0, covered })));
  assert.equal(await lockHolder(log), null);
});

test("a log deleted while it's read stays deleted, and its mark goes with it", async () => {
  const log = await logIn();
  await whileSyncLocked(log, () => undefined, async (guard) => (await guard(createJobLog(log)).append([record]), { result: 0, covered }));
  assert.ok(await readMark(log));
  await assert.rejects(
    whileSyncLocked(log, () => undefined, async (guard) => {
      const store = guard(createJobLog(log));
      await rm(log);
      await store.append([{ ...record, jobId: 2 }]);
      return { result: 0, covered };
    }),
    LogDeleted,
  );
  assert.equal(await exists(log), false);
  assert.equal(await readMark(log), null);
});

test("a mark beside a log someone deleted says nothing", async () => {
  const log = await logIn();
  await whileSyncLocked(log, () => undefined, async () => ({ result: 0, covered }));
  assert.ok(await readMark(log));
  await rm(log);
  assert.equal(await readMark(log), null);
});

test("a mark grows when a read meets the last one, and starts again past a gap", () => {
  const previous = { v: 1, since: "2026-12-10T00:00:00.000Z", through: "2026-12-20T00:00:00.000Z", by: "app" } as const;
  assert.deepEqual(markAfter(previous, { since: "2026-12-19T00:00:00.000Z", through: "2026-12-25T00:00:00.000Z" }, "app"), { v: 1, since: previous.since, through: "2026-12-25T00:00:00.000Z", by: "app" });
  assert.deepEqual(markAfter(previous, { since: "2026-12-22T00:00:00.000Z", through: "2026-12-25T00:00:00.000Z" }, "app"), { v: 1, since: "2026-12-22T00:00:00.000Z", through: "2026-12-25T00:00:00.000Z", by: "app" });
  // Whether it's private stays from the last read that saw, until another says.
  assert.equal(markAfter({ ...previous, private: true }, { since: "2026-12-19T00:00:00.000Z", through: "2026-12-25T00:00:00.000Z" }, "app").private, true);
  assert.equal(markAfter({ ...previous, private: true }, { since: "2026-12-19T00:00:00.000Z", through: "2026-12-25T00:00:00.000Z", private: false }, "app").private, false);
  // Chosen by a person once, it stays theirs.
  assert.equal(markAfter({ ...previous, by: "cli" }, covered, "app").by, "cli");
});
