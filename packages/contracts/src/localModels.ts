import * as Schema from "effect/Schema";

// A local model: one the owner serves on their own hardware with Ollama, LM Studio, llama.cpp or
// vLLM, on this machine or another on their network. An account on one is a label, a server's
// address, a model and the context it runs with. The server checks every address it sends to.

// Which server answered, which decides how it's spoken to: Ollama natively, the rest over their
// OpenAI-compatible API.
export const LocalServerKind = Schema.Literals(["ollama", "lmstudio", "llamacpp", "vllm", "openai"]);
export type LocalServerKind = typeof LocalServerKind.Type;

// A scheme, a host and maybe a port, nothing else. The server refuses more than syntax: see
// docs/local-models.md for which addresses it sends to.
export const LocalServerUrl = Schema.String.check(Schema.isPattern(/^https?:\/\/[^\s/?#@\\]{1,255}\/?$/));
// LM Studio and vLLM name models `publisher/model`; a name only ever goes in a request's JSON body.
export const LocalModelName = Schema.String.check(Schema.isPattern(/^[^\s\x00-\x1f\x7f]{1,200}$/));
export const LOCAL_CONTEXT_DEFAULT = 32_768;
// The least a thread can run in: its tools and instructions take about 5,000 tokens, the answer a
// quarter of the context, and the subject's evidence and the question need room too.
export const LOCAL_CONTEXT_MIN = 16_384;
export const LocalContextSize = Schema.Int.check(Schema.isBetween({ minimum: 2048, maximum: 1_048_576 }));

// What a local account runs on. `lan`: the owner confirmed that a thread's evidence crosses their
// network to this address; any address that isn't this machine's loopback needs it.
export const LocalAccountServer = Schema.Struct({
  url: LocalServerUrl,
  kind: LocalServerKind,
  model: LocalModelName,
  contextSize: LocalContextSize,
  lan: Schema.Boolean,
});
export type LocalAccountServer = typeof LocalAccountServer.Type;

// One model a server has. `contextRuns` is the context a turn would run with: the default, never
// above what the model or the loaded instance says. `unusable` says why it can't be picked.
export const LocalModel = Schema.Struct({
  id: Schema.String,
  sizeBytes: Schema.NullOr(Schema.Number),
  parameters: Schema.NullOr(Schema.String),
  contextMax: Schema.NullOr(Schema.Int),
  contextLoaded: Schema.NullOr(Schema.Int),
  contextRuns: Schema.Int,
  tools: Schema.Literals(["yes", "no", "unknown"]),
  unusable: Schema.NullOr(Schema.String),
  // What the context cache holds in memory, where the server's metadata says (Ollama's layer and
  // head counts), for a rough "will it fit": per token of context, and a fixed part for the layers
  // that keep only a sliding window.
  kvBytesPerToken: Schema.optionalKey(Schema.Number),
  kvFixedBytes: Schema.optionalKey(Schema.Number),
});
export type LocalModel = typeof LocalModel.Type;

// `hidden`: models the server lists that don't run on it, such as Ollama's cloud models.
// `machineMemoryBytes`: this machine's memory, when the server is on its loopback, and
// `ciMemoryBytes` what CI holds of it: its VMs and the memory it keeps free for jobs.
export const LocalServer = Schema.Struct({
  url: LocalServerUrl,
  kind: LocalServerKind,
  label: Schema.String,
  models: Schema.Array(LocalModel),
  hidden: Schema.Int,
  machineMemoryBytes: Schema.optionalKey(Schema.Number),
  ciMemoryBytes: Schema.optionalKey(Schema.Number),
});
export type LocalServer = typeof LocalServer.Type;

// What answered on this machine's own loopback at each known port, and what didn't, with what to start.
export const LocalDiscovery = Schema.Struct({
  servers: Schema.Array(LocalServer),
  silent: Schema.Array(Schema.Struct({ label: Schema.String, url: LocalServerUrl, start: Schema.String, command: Schema.optionalKey(Schema.String) })),
});
export type LocalDiscovery = typeof LocalDiscovery.Type;

// One real tool call: the time to the first word of the answer after it, and its speed.
export const LocalTestResult = Schema.Struct({ firstTokenMs: Schema.Number, tokensPerSecond: Schema.NullOr(Schema.Number), calledTool: Schema.Boolean });
export type LocalTestResult = typeof LocalTestResult.Type;

export class LocalModelError extends Schema.TaggedError<LocalModelError>()("LocalModelError", {
  reason: Schema.Literals(["address_refused", "needs_lan", "unreachable", "not_a_model_server", "key_refused", "model_missing", "no_tools", "bad_response", "timeout", "context_too_small"]),
  // What the owner reads: which address, what answered, what to start.
  detail: Schema.String,
}) {
  override get message() {
    return this.detail;
  }
}
