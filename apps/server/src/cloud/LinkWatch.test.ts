import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as AuthStore from "../auth/AuthStore.ts";
import * as ServerPaths from "../config/ServerPaths.ts";
import * as EnvironmentIdentity from "../environment/EnvironmentIdentity.ts";
import { writeTestLink } from "../testing/connectGrant.ts";
import * as CloudLink from "./CloudLink.ts";
import * as LinkWatch from "./LinkWatch.ts";

// The tunnel connector stops when `linkLeaves` finishes, so this is the decision it acts on.
test("a link that can't be read for a look leaves the connector running; one read as gone stops it", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "runnerbox-link-watch-"));
  await mkdir(join(stateDir, ".server"));
  const path = await writeTestLink(stateDir);
  const written = await readFile(path, "utf8");
  const layer = LinkWatch.layer.pipe(
    Layer.provideMerge(CloudLink.layer),
    Layer.provideMerge(Layer.mergeAll(AuthStore.layer, EnvironmentIdentity.layer(undefined))),
    Layer.provideMerge(ServerPaths.layer(stateDir)),
    Layer.provideMerge(NodeServices.layer),
  );
  try {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const watch = yield* LinkWatch.LinkWatch;
          const linkedAt = yield* SubscriptionRef.get(watch.linkedAt);
          assert.notEqual(linkedAt, null);
          let left = false;
          yield* LinkWatch.linkLeaves(watch, linkedAt ?? "").pipe(Effect.andThen(Effect.sync(() => void (left = true))), Effect.forkScoped);
          const look = watch.check.pipe(Effect.andThen(Effect.sleep("20 millis")));

          yield* Effect.promise(() => writeFile(path, "{"));
          yield* look;
          yield* Effect.promise(() => writeFile(path, written));
          yield* look;
          assert.equal(left, false);

          yield* Effect.promise(() => rm(path));
          yield* look;
          assert.equal(left, true);
        }).pipe(Effect.provide(layer)),
      ),
    );
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});
