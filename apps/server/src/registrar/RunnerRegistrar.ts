import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { refusePublicScope } from "runnerbox/src/github/public-scope.ts";
import { anyRunnerBusy, mintRegistration, removeRunner } from "runnerbox/src/github/runner-registration.ts";
import type { RegistrarAnswer } from "runnerbox/src/registrar/protocol.ts";
import { GitHubSignIn } from "../github/GitHubSignIn.ts";
import { RunnerQueue } from "../runners/RunnerQueue.ts";

// What `up` may ask, checked again here though only this user can reach the socket.
const Org = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9-]{1,39}$/));
const RunnerId = Schema.Int.check(Schema.isGreaterThan(0));
export const RegistrarRequest = Schema.Union([
  Schema.Struct({ op: Schema.Literal("mint"), org: Org, runnerName: Schema.String.check(Schema.isPattern(/^[\w.-]{1,64}$/)), label: Schema.String.check(Schema.isPattern(/^[\w.-]{1,100}$/)), allowPublicRepos: Schema.Boolean }),
  Schema.Struct({ op: Schema.Literal("remove"), org: Org, runnerId: RunnerId }),
  Schema.Struct({ op: Schema.Literal("busy"), org: Org, runnerIds: Schema.Array(RunnerId).check(Schema.isMaxLength(256)) }),
  Schema.Struct({ op: Schema.Literal("demand"), labels: Schema.Array(Schema.String.check(Schema.isPattern(/^[\w.-]{1,100}$/))).check(Schema.isMinLength(1), Schema.isMaxLength(64)) }),
]);
export type RegistrarRequest = typeof RegistrarRequest.Type;

// The GitHub calls, from the core, so `up` and `serve` register runners the same way.
export type RunnerCalls = {
  readonly refusePublic: typeof refusePublicScope;
  readonly mint: typeof mintRegistration;
  readonly remove: typeof removeRunner;
  readonly anyBusy: typeof anyRunnerBusy;
};
const github: RunnerCalls = { refusePublic: refusePublicScope, mint: mintRegistration, remove: removeRunner, anyBusy: anyRunnerBusy };

// Registers runners for `up` with this server's GitHub App sign-in, so the sign-in stays here and
// `up` only ever holds one job's registration, and tells a pool how many jobs wait for its labels.
// Answers every failure as text for `up`'s log.
export class RunnerRegistrar extends Context.Service<RunnerRegistrar, { readonly answer: (request: RegistrarRequest) => Effect.Effect<RegistrarAnswer> }>()(
  "runnerbox/registrar/RunnerRegistrar",
) {}

export const make = (calls: RunnerCalls) =>
  Effect.gen(function* () {
    const signedIn = yield* GitHubSignIn;
    const queue = yield* RunnerQueue;
    const answer = Effect.fn("RunnerRegistrar.answer")(function* (request: RegistrarRequest) {
      if (request.op === "demand") {
        const counts = yield* queue.demand;
        return { ok: true, waiting: counts === null ? null : Object.fromEntries(request.labels.map((label) => [label, counts[label] ?? 0])) } as const;
      }
      const token = signedIn.app === null ? null : yield* signedIn.token.pipe(Effect.orElseSucceed(() => null));
      if (token === null) return { ok: false, error: "runnerbox serve isn't signed in to GitHub. Sign in from the app's Settings, GitHub." } as const;
      const scope = { org: request.org };
      return yield* Effect.tryPromise(async (): Promise<RegistrarAnswer> => {
        switch (request.op) {
          case "mint": {
            if (!request.allowPublicRepos) await calls.refusePublic(scope, token);
            const { runnerId, jitConfig } = await calls.mint({ scope, token, runnerName: request.runnerName, label: request.label });
            return { ok: true, runnerId, jitConfig };
          }
          case "remove":
            await calls.remove({ scope, token, runnerId: request.runnerId });
            return { ok: true, removed: true };
          case "busy":
            return { ok: true, busy: await calls.anyBusy({ scope, token, runnerIds: request.runnerIds }) };
        }
      }).pipe(Effect.catch((error) => Effect.succeed({ ok: false, error: withHint(error.cause) } as const)));
    });
    return RunnerRegistrar.of({ answer });
  });

// GitHub's 403 here almost always means the App lacks the org permission, or the user isn't an org admin.
function withHint(cause: unknown) {
  const message = cause instanceof Error ? cause.message : String(cause);
  return message.includes("403")
    ? `${message}. The RunnerBox App needs the org's "Self-hosted runners: Read and write" permission, accepted by an org owner, and the signed-in user must be an org admin.`
    : message;
}

export const layer = Layer.effect(RunnerRegistrar, make(github));
