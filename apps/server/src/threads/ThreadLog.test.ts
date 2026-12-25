import assert from "node:assert/strict";
import { appendFile, mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import * as NodeServices from "@effect/platform-node/NodeServices";
import type { ThreadItem } from "@runnerbox/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as ThreadLog from "./ThreadLog.ts";

const id = "0123456789abcdef";
const header = { _tag: "Created", v: 1, id, subject: { _tag: "general" }, title: "A thread", packet: "", createdAt: "2026-01-01T00:00:00.000Z" } as const;
const message = (seq: number, text: string): ThreadItem => ({ _tag: "UserMessage", seq, turnId: `t${seq}`, text, at: "2026-01-01T00:00:00.000Z" });

// A log in a fresh directory, with `crash` writing what an append cut short would leave.
const withLog = async (crash: (path: string) => Promise<void>, after: ThreadItem) => {
  const serverDir = await mkdtemp(join(tmpdir(), "runnerbox-threadlog-"));
  const path = join(serverDir, "threads", `${id}.ndjson`);
  return Effect.runPromise(
    Effect.gen(function* () {
      const log = ThreadLog.make(yield* FileSystem.FileSystem, serverDir);
      yield* log.create(header);
      yield* log.append(id, message(1, "first"));
      yield* Effect.promise(() => crash(path));
      yield* log.append(id, after);
      return { file: yield* log.read(id), text: yield* Effect.promise(() => readFile(path, "utf8")) };
    }).pipe(Effect.provide(NodeServices.layer)),
  );
};

test("an append after a crash cut a line short drops the torn line and keeps the new one", async () => {
  const { file, text } = await withLog((path) => appendFile(path, '{"_tag":"UserMessage","seq":2,"te'), message(2, "again"));
  assert.deepEqual(file.items.map((item) => item.seq), [1, 2]);
  assert.ok(text.endsWith("\n"));
});

test("an append after a crash that only missed the newline keeps that last item", async () => {
  const { file } = await withLog((path) => appendFile(path, JSON.stringify(message(2, "whole"))), message(3, "next"));
  assert.deepEqual(file.items.map((item) => item.seq), [1, 2, 3]);
});
