import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import * as NodeServices from "@effect/platform-node/NodeServices";
import type { Review } from "@runnerbox/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as ServerPaths from "../config/ServerPaths.ts";
import * as ReviewStore from "./ReviewStore.ts";

const running: Review = {
  id: "r1", repo: "owner/name", number: 7, title: "A pull request", author: "someone", branch: "b", base: "main", headSha: "a".repeat(40), additions: 1, deletions: 0, changedFiles: 1,
  state: "running", startedAt: "2026-01-01T10:00:00Z", finishedAt: null, model: "opus", costUsd: null, filesRead: 0, score: null, impact: null, reach: null, verdict: null, findings: [], problem: null,
};

test("a review that ends while its file is being read reads as it was, never as cut short by a restart", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "runnerbox-review-store-"));
  try {
    await Effect.runPromise(
      Effect.gen(function* () {
        // The next file read is held once it has the file's text, as a slow read would be.
        const held = { next: false, read: yield* Deferred.make<void>(), go: yield* Deferred.make<void>() };
        const real = yield* FileSystem.FileSystem;
        const files = FileSystem.FileSystem.of({
          ...real,
          readFileString: (path, encoding) =>
            real.readFileString(path, encoding).pipe(
              Effect.tap(() => {
                if (!held.next) return Effect.void;
                held.next = false;
                return Deferred.succeed(held.read, undefined).pipe(Effect.andThen(Deferred.await(held.go)));
              }),
            ),
        });
        const store = yield* ReviewStore.ReviewStore.pipe(Effect.provide(ReviewStore.layer.pipe(Layer.provide(ServerPaths.layer(stateDir)), Layer.provide(Layer.succeed(FileSystem.FileSystem, files)))));

        const finish = yield* Deferred.make<void>();
        const review = yield* store.live(running.id, store.put(running).pipe(Effect.andThen(Deferred.await(finish)), Effect.andThen(store.put({ ...running, state: "stopped", finishedAt: "2026-01-01T10:01:00Z" })))).pipe(Effect.forkChild);
        // A reader gets the file while the review runs, and is held there while the review ends.
        while ((yield* store.list(running.repo, running.number)).length === 0) yield* Effect.yieldNow;
        held.next = true;
        const reader = yield* store.list(running.repo, running.number).pipe(Effect.forkChild);
        yield* Deferred.await(held.read);
        yield* Deferred.succeed(finish, undefined);
        yield* Fiber.join(review);
        yield* Deferred.succeed(held.go, undefined);
        assert.deepEqual((yield* Fiber.join(reader)).map(({ state }) => state), ["running"]);
        assert.deepEqual((yield* store.list(running.repo, running.number)).map(({ state }) => state), ["stopped"]);
      }).pipe(Effect.provide(NodeServices.layer)),
    );
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

test("reviews that fail past the most kept never push out a pull request's newest finished one, which holds its open findings", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "runnerbox-review-store-"));
  try {
    const kept = await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* ReviewStore.ReviewStore.pipe(Effect.provide(ReviewStore.layer.pipe(Layer.provide(ServerPaths.layer(stateDir)))));
        const at = (minute: number) => `2026-01-01T10:${String(minute).padStart(2, "0")}:00Z`;
        yield* store.put({ ...running, id: "done", state: "done", startedAt: at(0) });
        for (let minute = 1; minute <= 25; minute += 1) yield* store.put({ ...running, id: `failed-${minute}`, state: "failed", startedAt: at(minute) });
        return yield* store.list(running.repo, running.number);
      }).pipe(Effect.provide(NodeServices.layer)),
    );
    assert.deepEqual([kept.length, kept[0]?.id, kept.at(-1)?.id], [20, "failed-25", "done"]);
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

test("a review that wouldn't read back is refused, and the pull request's file stays as it was", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "runnerbox-review-store-"));
  try {
    await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* ReviewStore.ReviewStore;
        const done: Review = { ...running, state: "done", finishedAt: "2026-01-01T10:01:00Z" };
        yield* store.put(done);
        // A reason longer than a review keeps would leave a file nothing can read.
        const broken = yield* Effect.exit(store.put({ ...done, linkedSkipped: [{ repo: "owner/lib", why: "x".repeat(301) }] }));
        assert.equal(broken._tag, "Failure");
        assert.deepEqual((yield* store.list(done.repo, done.number)).map((each) => each.linkedSkipped), [undefined]);
      }).pipe(Effect.provide(ReviewStore.layer.pipe(Layer.provide(ServerPaths.layer(stateDir)), Layer.provide(NodeServices.layer)))),
    );
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});
