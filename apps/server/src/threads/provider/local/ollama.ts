import { LocalModelError, type LocalModel } from "@runnerbox/contracts";
import * as Schema from "effect/Schema";
import { type Chat, type ChatMessage, ContextOverflow, isOverflow, type ToolCall } from "./chat.ts";
import { type Endpoint, GENERATION, getJson, LISTING, type Limits, lines, send } from "./http.ts";
import { type KvCache, kvCache } from "./kvCache.ts";
import { contextRuns, unusable } from "./models.ts";

// Ollama, spoken to natively: its OpenAI-compatible endpoint can't set the context, and Ollama
// otherwise runs a model at its own default and cuts what doesn't fit without saying so.
// `/api/chat` takes `options.num_ctx`. `/api/tags` lists models, `/api/show` says what one can do
// and its trained context, `/api/ps` what's loaded now.

const opt = <S extends Schema.Top>(schema: S) => Schema.optional(Schema.NullOr(schema));
const Tags = Schema.Struct({
  models: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      size: opt(Schema.Number),
      // Set on a model Ollama runs on another host, such as its cloud.
      remote_model: opt(Schema.String),
      remote_host: opt(Schema.String),
      details: opt(Schema.Struct({ parameter_size: opt(Schema.String) })),
    }),
  ),
});
const Show = Schema.Struct({
  capabilities: opt(Schema.Array(Schema.String)),
  model_info: opt(Schema.Record(Schema.String, Schema.Unknown)),
  remote_model: opt(Schema.String),
  remote_host: opt(Schema.String),
});
const Ps = Schema.Struct({ models: Schema.Array(Schema.Struct({ name: Schema.String, context_length: opt(Schema.Number) })) });
const Line = Schema.fromJsonString(
  Schema.Struct({
    message: opt(
      Schema.Struct({
        content: opt(Schema.String),
        thinking: opt(Schema.String),
        tool_calls: opt(Schema.Array(Schema.Struct({ id: opt(Schema.String), function: Schema.Struct({ name: Schema.String, arguments: Schema.Unknown }) }))),
      }),
    ),
    done: opt(Schema.Boolean),
    done_reason: opt(Schema.String),
    prompt_eval_count: opt(Schema.Number),
    eval_count: opt(Schema.Number),
    eval_duration: opt(Schema.Number),
    error: opt(Schema.String),
  }),
);
const decodeTags = Schema.decodeUnknownOption(Tags);
const decodeShow = Schema.decodeUnknownOption(Show);
const decodePs = Schema.decodeUnknownOption(Ps);
const decodeLine = Schema.decodeUnknownOption(Line);

// A model Ollama serves from somewhere else, which a local account must never use.
const remote = (model: { readonly name: string; readonly remote_model?: string | null | undefined; readonly remote_host?: string | null | undefined }) =>
  Boolean(model.remote_host) || Boolean(model.remote_model) || /[:-]cloud$/i.test(model.name);

const bad = (endpoint: Endpoint, what: string) => new LocalModelError({ reason: "bad_response", detail: `${endpoint.target.url} described ${what} in a way Runnerbox couldn't read.` });

// Whether `/api/tags` answers as Ollama's does, which tells Ollama from other servers.
export async function isOllama(endpoint: Endpoint, signal?: AbortSignal) {
  const json = await getJson(endpoint, "GET", "/api/tags", undefined, LISTING, signal);
  return json !== null && decodeTags(json)._tag === "Some";
}

type Shown = { readonly tools: LocalModel["tools"]; readonly contextMax: number | null; readonly remote: boolean; readonly thinks: boolean; readonly vision: LocalModel["tools"]; readonly kv: KvCache | null };

async function show(endpoint: Endpoint, name: string, signal?: AbortSignal): Promise<Shown | null> {
  const json = await getJson(endpoint, "POST", "/api/show", { model: name }, LISTING, signal);
  if (json === null) return null;
  const shown = decodeShow(json);
  if (shown._tag === "None") throw bad(endpoint, name);
  const { capabilities, model_info } = shown.value;
  // `<architecture>.context_length`, the context the model was trained with. Others end the same
  // way, such as `<architecture>.rope.scaling.original_context_length`, which is far smaller.
  const trained = Object.entries(model_info ?? {}).find(([key, value]) => /^[^.]+\.context_length$/.test(key) && typeof value === "number")?.[1];
  const can = (capability: string) => (capabilities == null ? "unknown" : capabilities.includes(capability) ? "yes" : "no");
  return {
    tools: can("tools"),
    contextMax: typeof trained === "number" ? trained : null,
    remote: remote({ name, ...shown.value }),
    thinks: capabilities?.includes("thinking") ?? false,
    vision: can("vision"),
    kv: kvCache(model_info ?? {}),
  };
}

async function loaded(endpoint: Endpoint, signal?: AbortSignal) {
  const json = await getJson(endpoint, "GET", "/api/ps", undefined, LISTING, signal);
  const ps = json === null ? null : decodePs(json);
  return new Map((ps?._tag === "Some" ? ps.value.models : []).map((model) => [model.name, model.context_length ?? null]));
}

// Every model this Ollama runs itself, with what each can do. Cloud models are counted, not listed.
export async function ollamaModels(endpoint: Endpoint, signal?: AbortSignal): Promise<{ readonly models: ReadonlyArray<LocalModel>; readonly hidden: number }> {
  const json = await getJson(endpoint, "GET", "/api/tags", undefined, LISTING, signal);
  const tags = json === null ? null : decodeTags(json);
  if (tags === null || tags._tag === "None") throw bad(endpoint, "its models");
  const own = tags.value.models.filter((model) => !remote(model));
  const running = await loaded(endpoint, signal);
  const models: Array<LocalModel> = [];
  let hidden = tags.value.models.length - own.length;
  for (const model of own) {
    const shown = await show(endpoint, model.name, signal);
    if (shown?.remote) {
      hidden += 1;
      continue;
    }
    const tools = shown?.tools ?? "unknown";
    const contextMax = shown?.contextMax ?? null;
    models.push({
      id: model.name,
      sizeBytes: model.size ?? null,
      parameters: model.details?.parameter_size ?? null,
      contextMax,
      contextLoaded: running.get(model.name) ?? null,
      // Ollama loads a model at the context each request names, so what's loaded doesn't bound it.
      contextRuns: contextRuns(contextMax, null),
      tools,
      unusable: unusable(model.name, tools, contextRuns(contextMax, null)),
      ...(shown?.kv == null ? {} : { kvBytesPerToken: shown.kv.perToken, kvFixedBytes: shown.kv.fixed }),
    });
  }
  return { models, hidden };
}

// One model, as a turn needs it: there, run here, and able to call tools.
export async function ollamaModel(endpoint: Endpoint, name: string, signal?: AbortSignal) {
  const shown = await show(endpoint, name, signal);
  if (shown === null) return null;
  if (shown.remote) throw new LocalModelError({ reason: "model_missing", detail: `${name} runs on Ollama's cloud, not on your hardware, so a local account doesn't use it.` });
  return { tools: shown.tools, contextMax: shown.contextMax, contextLoaded: null, thinks: shown.thinks, vision: shown.vision };
}

const argumentsObject = (text: string): unknown => {
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
};

const toOllama = (message: ChatMessage) => {
  switch (message.role) {
    case "system":
      return { role: "system", content: message.content };
    case "user":
      return { role: "user", content: message.content, ...(message.images.length === 0 ? {} : { images: message.images.map((image) => image.base64) }) };
    case "assistant":
      return {
        role: "assistant",
        content: message.content,
        ...(message.thinking === "" ? {} : { thinking: message.thinking }),
        ...(message.toolCalls.length === 0 ? {} : { tool_calls: message.toolCalls.map((call) => ({ function: { name: call.name, arguments: argumentsObject(call.arguments) } })) }),
      };
    case "tool":
      return { role: "tool", content: message.content, tool_name: message.name };
  }
};

// `thinks` asks a reasoning model to send its reasoning apart, so only its answer reaches the thread.
export const ollamaChat =
  (endpoint: Endpoint, thinks: boolean, limits: Limits = GENERATION): Chat =>
  async function* (request, signal) {
    const body = {
      model: request.model,
      messages: request.messages.map(toOllama),
      ...(request.tools.length === 0 ? {} : { tools: request.tools.map((tool) => ({ type: "function", function: tool })) }),
      stream: true,
      // Ollama otherwise drops the oldest messages to fit, and shifts the context while it writes,
      // both without a word. Without them it refuses, and the loop trims instead.
      truncate: false,
      shift: false,
      // Only a model Ollama says reasons is told whether to; others refuse the option.
      ...(thinks ? { think: request.think ?? true } : {}),
      ...(request.schema === undefined ? {} : { format: request.schema }),
      options: { num_ctx: request.contextSize, num_predict: request.maxTokens, ...(request.temperature === undefined ? {} : { temperature: request.temperature }) },
    };
    const reply = await send(endpoint, "POST", "/api/chat", body, limits, signal).catch((error: unknown) => {
      throw error instanceof LocalModelError && isOverflow(error.detail) ? new ContextOverflow(error.detail) : error;
    });
    if (reply.status === 404) throw new LocalModelError({ reason: "model_missing", detail: `Ollama at ${endpoint.target.url} doesn't have ${request.model}. Run \`ollama pull ${request.model}\`.` });
    const toolCalls: Array<ToolCall> = [];
    for await (const text of lines(reply.chunks)) {
      const line = decodeLine(text);
      if (line._tag === "None") throw bad(endpoint, "its answer");
      const { message, error } = line.value;
      if (error) throw isOverflow(error) ? new ContextOverflow(error) : new LocalModelError({ reason: "bad_response", detail: `Ollama: ${error.slice(0, 300)}` });
      if (message?.thinking) yield { _tag: "Thinking", text: message.thinking };
      if (message?.content) yield { _tag: "Text", text: message.content };
      // Ollama sends each call whole; several chunks may each carry some.
      for (const call of message?.tool_calls ?? []) toolCalls.push({ id: call.id ?? `call_${toolCalls.length + 1}`, name: call.function.name, arguments: typeof call.function.arguments === "string" ? call.function.arguments : JSON.stringify(call.function.arguments ?? {}) });
      if (line.value.done) {
        const reason = line.value.done_reason;
        yield {
          _tag: "End",
          toolCalls,
          finish: toolCalls.length > 0 ? "tool_calls" : reason === "length" ? "length" : reason === "stop" ? "stop" : "other",
          promptTokens: line.value.prompt_eval_count ?? null,
          outputTokens: line.value.eval_count ?? null,
          outputMs: line.value.eval_duration == null ? null : line.value.eval_duration / 1e6,
        };
        return;
      }
    }
    throw new LocalModelError({ reason: "bad_response", detail: `${endpoint.target.url} stopped partway through its answer.` });
  };
