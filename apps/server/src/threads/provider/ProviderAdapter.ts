import type { HarnessModel, LocalAccountServer, ProviderStatus } from "@runnerbox/contracts";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as Stream from "effect/Stream";

// Why a turn failed when the account it ran on can't be used for now, rather than the turn itself:
// the provider refused the account, a billing problem, a sign-in that no longer works, an account to
// verify, an API key refused or without credit, or a usage limit, with when it resets in epoch
// milliseconds when the provider said. A caller can wait for the account instead of retrying.
export const AccountProblem = Schema.Struct({ kind: Schema.Literals(["refused", "billing", "sign_in", "verify", "key_refused", "no_credit", "limit"]), resetsAt: Schema.NullOr(Schema.Number) });
export type AccountProblem = typeof AccountProblem.Type;

export class ProviderError extends Schema.TaggedError<ProviderError>()("ProviderError", { message: Schema.String, account: Schema.optionalKey(AccountProblem) }) {}

// What one turn produces, in order. `Text` closes the text its deltas streamed.
export type ProviderEvent =
  | { readonly _tag: "TextDelta"; readonly text: string }
  | { readonly _tag: "Text"; readonly text: string }
  | { readonly _tag: "ToolCall"; readonly name: string; readonly input: unknown }
  | { readonly _tag: "Done"; readonly costUsd: number | null };

export type TurnInput = {
  readonly systemPrompt: string;
  // The whole conversation so far, packet first. Threads keep their own log, so a provider never
  // needs session state of its own, and a thread survives the provider's process.
  readonly prompt: string;
  // Images the owner attached to this question, sent beside the prompt for the model to see.
  readonly images: ReadonlyArray<TurnImage>;
  // runnerbox's own `/mcp` on loopback, and a read-only token that lasts this turn only.
  readonly mcp: { readonly url: string; readonly token: string };
  // Whether the thread has a reproduce running, which adds its shell tool to this turn.
  readonly reproduce: boolean;
  // Whether the turn may record a proposed change: one the owner asked, not a monitor's.
  readonly propose: boolean;
  // A review's turn: its only tools read the pull request's code and hand the review in, and it
  // gets the steps and effort reading a codebase takes.
  readonly review: boolean;
  // The effort level picked for this turn, one its model offers; null for the model's own default.
  readonly effort: string | null;
  // The account the turn runs as. Its key, if any, is the only credential that reaches the provider.
  readonly account: TurnAccount;
};

export type TurnImage = { readonly mimeType: string; readonly base64: string };

// `home`: the owner's own CLI home, absolute, when the account uses their login; null for Runnerbox's own.
// `local`: a local model's account only, the server and model it runs on; `model` then plays no part.
export type TurnAccount = { readonly label: string; readonly model: string | null; readonly apiKey: string | null; readonly home: string | null; readonly local?: LocalAccountServer };

// What a driver needs to say whether an account can run turns. A local model's account is checked
// by asking its server, with its key.
export type StatusAccount = { readonly hasKey: boolean; readonly home: string | null; readonly local?: { readonly server: LocalAccountServer; readonly apiKey: string | null } };

// One driver: how turns run on one kind of provider, Claude, Codex or a local model, each registered in Drivers.
// Interrupting the stream must stop the provider's work.
export class ProviderAdapter extends Context.Service<
  ProviderAdapter,
  {
    // Whether an account can run turns here: an API account needs only the CLI, a subscription
    // account also needs its login, and a local model's account its server and model.
    readonly status: (account: StatusAccount) => Effect.Effect<ProviderStatus>;
    // The models a turn may pick here: the driver's own list, less any the installed CLI can't run.
    // Empty where each account has its own model, as a local model's does.
    readonly models: Effect.Effect<ReadonlyArray<HarnessModel>>;
    readonly runTurn: (input: TurnInput) => Stream.Stream<ProviderEvent, ProviderError>;
  }
>()("runnerbox/server/threads/ProviderAdapter") {}

// Codex's adapter, apart from Claude's, so a server runs Codex only when it was given one.
export class CodexProviderAdapter extends Context.Service<CodexProviderAdapter, ProviderAdapter["Service"]>()("runnerbox/server/threads/CodexProviderAdapter") {}

// Local models' adapter: Runnerbox's own loop against the owner's model server. Every server runs it.
export class LocalProviderAdapter extends Context.Service<LocalProviderAdapter, ProviderAdapter["Service"]>()("runnerbox/server/threads/LocalProviderAdapter") {}
