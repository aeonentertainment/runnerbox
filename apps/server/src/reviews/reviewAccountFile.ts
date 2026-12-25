import { join } from "node:path";
import { ReviewError } from "@runnerbox/contracts";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { writeFileAtomic } from "../config/atomicWrite.ts";

// The account reviews run on, in `.server/review-account.json`, a file of its own so a server from
// before the choice, which rewrites the review settings, never drops it.
const AccountFile = Schema.Struct({ v: Schema.Literal(1), accountId: Schema.String });
const decodeFile = Schema.decodeUnknownOption(Schema.fromJsonString(AccountFile));

export const makeAccountFile = (fs: FileSystem.FileSystem, serverDir: string) =>
  Effect.gen(function* () {
    const path = join(serverDir, "review-account.json");
    const lock = yield* Semaphore.make(1);
    const changed = yield* SubscriptionRef.make(0);
    const unreadable = () => new ReviewError({ reason: "unreadable" });
    const read = fs.readFileString(path).pipe(
      Effect.map((text) => Option.map(decodeFile(text), (file) => file.accountId)),
      Effect.catchTag("PlatformError", (error) => (error.reason._tag === "NotFound" ? Effect.succeed(Option.none<string>()) : Effect.fail(error))),
      Effect.mapError(unreadable),
    );
    const write = (accountId: string) =>
      fs.makeDirectory(serverDir, { recursive: true, mode: 0o700 }).pipe(
        Effect.andThen(writeFileAtomic(fs, path, `${JSON.stringify({ v: 1, accountId })}\n`)),
        Effect.mapError(unreadable),
        Effect.andThen(SubscriptionRef.update(changed, (count) => count + 1)),
      );
    return {
      // The chosen account, or, before there is one, `first`'s, written out as the choice unless
      // one was made while it was worked out. Null, and nothing written, when `first` has none.
      chosen: <E>(first: Effect.Effect<string | null, E>) =>
        Effect.gen(function* () {
          const found = yield* read;
          if (Option.isSome(found)) return found.value;
          const id = yield* first;
          if (id === null) return null;
          return yield* lock.withPermits(1)(
            Effect.gen(function* () {
              const now = yield* read;
              if (Option.isSome(now)) return now.value;
              yield* write(id);
              return id;
            }),
          );
        }),
      choose: (accountId: string) => lock.withPermits(1)(write(accountId)),
      changed: SubscriptionRef.changes(changed),
    };
  });
