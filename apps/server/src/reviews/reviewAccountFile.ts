import { join } from "node:path";
import { ReviewError } from "@runnerbox/contracts";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { writeFileAtomic } from "../config/atomicWrite.ts";

// Which account reviews run on, in `.server/review-account.json`, a file of its own so a server
// from before the choice, which rewrites the review settings, never drops it. It holds the chosen
// account, or that reviews need a choice, as when the account they ran on before is gone. A file
// with both needs a choice.
// `posting` is the model server and model of the chosen local account the owner turned posting to
// GitHub on for: picking another account, or the account moving to another of either, turns it off.
const Posting = Schema.Struct({ url: Schema.String, model: Schema.String });
export type Posting = typeof Posting.Type;
const AccountFile = Schema.Union([
  Schema.Struct({ v: Schema.Literal(1), needsChoice: Schema.Literal(true) }),
  Schema.Struct({ v: Schema.Literal(1), accountId: Schema.String, posting: Schema.optionalKey(Posting) }),
]);
const decodeFile = Schema.decodeUnknownOption(Schema.fromJsonString(AccountFile));

// `Unreadable` for a file that's there but can't be read or isn't one this server knows, such as a
// newer server's: it's left as it is, and reviews wait until the owner picks an account.
export type Choice = { readonly _tag: "Chosen"; readonly accountId: string; readonly posting: Posting | null } | { readonly _tag: "NeedsChoice" } | { readonly _tag: "Unreadable" };
const UNREADABLE: Choice = { _tag: "Unreadable" };
const NEEDS_CHOICE: Choice = { _tag: "NeedsChoice" };

export const makeAccountFile = (fs: FileSystem.FileSystem, serverDir: string) =>
  Effect.gen(function* () {
    const path = join(serverDir, "review-account.json");
    const lock = yield* Semaphore.make(1);
    const changed = yield* SubscriptionRef.make(0);
    // Null only when there's no file at all.
    const read = fs.readFileString(path).pipe(
      Effect.map((text): Choice => {
        const file = decodeFile(text);
        if (file._tag === "None") return UNREADABLE;
        return "needsChoice" in file.value ? NEEDS_CHOICE : { _tag: "Chosen", accountId: file.value.accountId, posting: file.value.posting ?? null };
      }),
      Effect.catchTag("PlatformError", (error) => Effect.succeed(error.reason._tag === "NotFound" ? null : UNREADABLE)),
    );
    const write = (file: typeof AccountFile.Type) =>
      fs.makeDirectory(serverDir, { recursive: true, mode: 0o700 }).pipe(
        Effect.andThen(writeFileAtomic(fs, path, `${JSON.stringify(file)}\n`)),
        Effect.mapError(() => new ReviewError({ reason: "unreadable" })),
        Effect.andThen(SubscriptionRef.update(changed, (count) => count + 1)),
      );
    return {
      // The choice as the file has it. Only when there's no file is `first` asked, once, under the
      // lock: the account reviews ran on before there was a choice, or null for none, which then
      // needs one. Either is written out, so it's never asked again.
      choice: <E>(first: Effect.Effect<string | null, E>) =>
        Effect.gen(function* () {
          const found = yield* read;
          if (found !== null) return found;
          return yield* lock.withPermits(1)(
            Effect.gen(function* () {
              const now = yield* read;
              if (now !== null) return now;
              const id = yield* first;
              yield* write(id === null ? { v: 1, needsChoice: true } : { v: 1, accountId: id });
              return id === null ? NEEDS_CHOICE : ({ _tag: "Chosen", accountId: id, posting: null } satisfies Choice);
            }),
          );
        }),
      // Picking the account it is keeps its posting; picking another turns posting off.
      choose: (accountId: string) =>
        lock.withPermits(1)(
          read.pipe(Effect.flatMap((now) => write({ v: 1, accountId, ...(now?._tag === "Chosen" && now.accountId === accountId && now.posting !== null ? { posting: now.posting } : {}) }))),
        ),
      // Turns posting on for the chosen account as it runs now, on `server`, or off with null.
      setPosting: (server: Posting | null) =>
        lock.withPermits(1)(
          read.pipe(Effect.flatMap((now) => (now?._tag !== "Chosen" ? Effect.void : write({ v: 1, accountId: now.accountId, ...(server === null ? {} : { posting: server }) })))),
        ),
      changed: SubscriptionRef.changes(changed),
    };
  });
