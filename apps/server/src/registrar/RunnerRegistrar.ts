import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { refusePublicScope } from "runnerbox/src/github/public-scope.ts";
import { waitAsked } from "runnerbox/src/github/github-refused.ts";
import { anyRunnerBusy, mintRegistration, removeDeadRunners, removeRunner, runnerEnd } from "runnerbox/src/github/runner-registration.ts";
import type { RegistrarAnswer } from "runnerbox/src/registrar/protocol.ts";
import { GitHubSignIn } from "../github/GitHubSignIn.ts";
import { PoolScopes } from "../runners/PoolScopes.ts";
import { RunnerQueue } from "../runners/RunnerQueue.ts";

// What `up` may ask, checked again here though only this user can reach the socket.
const Org = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9-]{1,39}$/));
const RunnerId = Schema.Int.check(Schema.isGreaterThan(0));
const Label = Schema.String.check(Schema.isPattern(/^[\w.-]{1,100}$/));
// One kind's jobs: its label, in its org or repository.
const DemandWant = Schema.Union([Schema.Struct({ label: Label, org: Org }), Schema.Struct({ label: Label, repo: Schema.String.check(Schema.isPattern(/^[\w.-]+\/[\w.-]+$/)) })]);
export const RegistrarRequest = Schema.Union([
  Schema.Struct({ op: Schema.Literal("mint"), org: Org, runnerName: Schema.String.check(Schema.isPattern(/^[\w.-]{1,64}$/)), label: Schema.String.check(Schema.isPattern(/^[\w.-]{1,100}$/)), allowPublicRepos: Schema.Boolean }),
  Schema.Struct({ op: Schema.Literal("remove"), org: Org, runnerId: RunnerId }),
  Schema.Struct({ op: Schema.Literal("busy"), org: Org, runnerIds: Schema.Array(RunnerId).check(Schema.isMaxLength(256)) }),
  Schema.Struct({ op: Schema.Literal("remove-dead"), org: Org, prefix: Schema.String.check(Schema.isPattern(/^[\w.-]{1,64}$/)), before: Schema.Int.check(Schema.isGreaterThan(0)) }),
  Schema.Struct({ op: Schema.Literal("demand"), wants: Schema.Array(DemandWant).check(Schema.isMinLength(1), Schema.isMaxLength(64)) }),
  Schema.Struct({ op: Schema.Literal("runner-end"), org: Org, version: Schema.String.check(Schema.isPattern(/^\d+(?:\.\d+){1,3}$/)) }),
]);
export type RegistrarRequest = typeof RegistrarRequest.Type;

// The GitHub calls, from the core, so `up` and `serve` register runners the same way.
export type RunnerCalls = {
  readonly refusePublic: typeof refusePublicScope;
  readonly mint: typeof mintRegistration;
  readonly remove: typeof removeRunner;
  readonly anyBusy: typeof anyRunnerBusy;
  readonly removeDead: typeof removeDeadRunners;
  readonly runnerEnd: typeof runnerEnd;
};
const github: RunnerCalls = { refusePublic: refusePublicScope, mint: mintRegistration, remove: removeRunner, anyBusy: anyRunnerBusy, removeDead: removeDeadRunners, runnerEnd };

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
    const pools = yield* PoolScopes;
    const answer = Effect.fn("RunnerRegistrar.answer")(function* (request: RegistrarRequest) {
      if (request.op === "demand") {
        yield* pools.saw(request.wants);
        const jobs = yield* queue.demand;
        // GitHub names are case-insensitive, so an org or repository matches in any case.
        const matches = (want: (typeof request.wants)[number], repo: string) =>
          "org" in want ? repo.split("/")[0]?.toLowerCase() === want.org.toLowerCase() : repo.toLowerCase() === want.repo.toLowerCase();
        return { ok: true, waiting: jobs === null ? null : request.wants.map((want) => jobs.filter((job) => job.label === want.label && matches(want, job.repo)).length) } as const;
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
          case "remove": {
            const removal = await calls.remove({ scope, token, runnerId: request.runnerId });
            return removal === "removed" ? { ok: true, removed: true } : { ok: true, removed: false, because: removal };
          }
          case "busy":
            return { ok: true, busy: await calls.anyBusy({ scope, token, runnerIds: request.runnerIds }) };
          case "remove-dead":
            return { ok: true, dead: await calls.removeDead({ scope, token, prefix: request.prefix, before: request.before }) };
          case "runner-end":
            return { ok: true, endsAt: await calls.runnerEnd({ scope, token, version: request.version }) };
        }
      }).pipe(
        Effect.catch((error) => {
          const retryAfterMs = waitAsked(error.cause);
          return Effect.succeed({ ok: false, error: withHint(error.cause), ...(retryAfterMs === null ? {} : { retryAfterMs: Math.round(retryAfterMs) }) } as const);
        }),
      );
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
