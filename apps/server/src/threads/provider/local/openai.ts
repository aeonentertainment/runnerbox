import { LocalModelError, type LocalModel, type LocalServerKind } from "@runnerbox/contracts";
import * as Schema from "effect/Schema";
import { type Chat, type ChatMessage, ContextOverflow, isOverflow, type ToolCall } from "./chat.ts";
import { type Endpoint, GENERATION, getJson, LISTING, type Limits, lines, send } from "./http.ts";
import { contextRuns, unusable } from "./models.ts";

// LM Studio, llama.cpp, vLLM and other servers, over the OpenAI-compatible `/v1/models` and
// `/v1/chat/completions`. None takes a context per request, so the loop budgets for the one the
// server has: LM Studio's loaded instance (`/api/v1/models`), llama.cpp's slots (`/props`), or
// vLLM's `max_model_len`.

const opt = <S extends Schema.Top>(schema: S) => Schema.optional(Schema.NullOr(schema));
const yesNo = (value: boolean | null | undefined): LocalModel["tools"] => (value == null ? "unknown" : value ? "yes" : "no");
const V1Models = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      owned_by: opt(Schema.String),
      max_model_len: opt(Schema.Number),
      meta: opt(Schema.Struct({ n_ctx_train: opt(Schema.Number), n_params: opt(Schema.Number), size: opt(Schema.Number) })),
    }),
  ),
});
const LmStudioModels = Schema.Struct({
  models: Schema.Array(
    Schema.Struct({
      type: opt(Schema.String),
      key: Schema.String,
      size_bytes: opt(Schema.Number),
      params_string: opt(Schema.String),
      max_context_length: opt(Schema.Number),
      capabilities: opt(Schema.Struct({ trained_for_tool_use: opt(Schema.Boolean), vision: opt(Schema.Boolean) })),
      loaded_instances: opt(Schema.Array(Schema.Struct({ config: opt(Schema.Struct({ context_length: opt(Schema.Number) })) }))),
    }),
  ),
});
const Props = Schema.Struct({
  n_ctx: opt(Schema.Number),
  default_generation_settings: opt(Schema.Struct({ n_ctx: opt(Schema.Number) })),
  chat_template_caps: opt(Schema.Struct({ supports_tool_calls: opt(Schema.Boolean) })),
});
const Delta = Schema.Struct({
  content: opt(Schema.String),
  reasoning_content: opt(Schema.String),
  reasoning: opt(Schema.String),
  tool_calls: opt(Schema.Array(Schema.Struct({ index: opt(Schema.Number), id: opt(Schema.String), function: opt(Schema.Struct({ name: opt(Schema.String), arguments: opt(Schema.String) })) }))),
});
const Event = Schema.fromJsonString(
  Schema.Struct({
    choices: opt(Schema.Array(Schema.Struct({ delta: opt(Delta), finish_reason: opt(Schema.String) }))),
    usage: opt(Schema.Struct({ prompt_tokens: opt(Schema.Number), completion_tokens: opt(Schema.Number) })),
    error: opt(Schema.Unknown),
  }),
);
const decodeV1 = Schema.decodeUnknownOption(V1Models);
const decodeLmStudio = Schema.decodeUnknownOption(LmStudioModels);
const decodeProps = Schema.decodeUnknownOption(Props);
const decodeEvent = Schema.decodeUnknownOption(Event);

const bad = (endpoint: Endpoint, what: string) => new LocalModelError({ reason: "bad_response", detail: `${endpoint.target.url} described ${what} in a way Runnerbox couldn't read.` });

async function lmStudio(endpoint: Endpoint, signal?: AbortSignal) {
  const json = await getJson(endpoint, "GET", "/api/v1/models", undefined, LISTING, signal);
  const decoded = json === null ? null : decodeLmStudio(json);
  return decoded?._tag === "Some" ? decoded.value.models.filter((model) => model.type == null || model.type === "llm") : null;
}

async function v1(endpoint: Endpoint, signal?: AbortSignal) {
  const json = await getJson(endpoint, "GET", "/v1/models", undefined, LISTING, signal);
  const decoded = json === null ? null : decodeV1(json);
  return decoded?._tag === "Some" ? decoded.value.data : null;
}

export const isLmStudio = async (endpoint: Endpoint, signal?: AbortSignal) => (await lmStudio(endpoint, signal)) !== null;

// Which other OpenAI-compatible server answers, or null when none does.
export async function openaiKind(endpoint: Endpoint, signal?: AbortSignal): Promise<"llamacpp" | "vllm" | "openai" | null> {
  const data = await v1(endpoint, signal);
  if (data === null) return null;
  if (data.some((model) => model.owned_by === "llamacpp" || model.meta != null)) return "llamacpp";
  if (data.some((model) => model.owned_by === "vllm" || model.max_model_len != null)) return "vllm";
  return "openai";
}

// llama.cpp serves one model, at the context each slot has.
async function llamaProps(endpoint: Endpoint, signal?: AbortSignal) {
  const json = await getJson(endpoint, "GET", "/props", undefined, LISTING, signal);
  const props = json === null ? null : decodeProps(json);
  if (props?._tag !== "Some") return { contextLoaded: null, tools: yesNo(null) };
  return { contextLoaded: props.value.default_generation_settings?.n_ctx ?? props.value.n_ctx ?? null, tools: yesNo(props.value.chat_template_caps?.supports_tool_calls) };
}

type Facts = { readonly id: string; readonly sizeBytes: number | null; readonly parameters: string | null; readonly contextMax: number | null; readonly contextLoaded: number | null; readonly tools: LocalModel["tools"]; readonly vision: LocalModel["tools"] };
const asModel = ({ vision: _, ...facts }: Facts): LocalModel => ({ ...facts, contextRuns: contextRuns(facts.contextMax, facts.contextLoaded), unusable: unusable(facts.id, facts.tools, contextRuns(facts.contextMax, facts.contextLoaded)) });

async function facts(endpoint: Endpoint, kind: Exclude<LocalServerKind, "ollama">, signal?: AbortSignal): Promise<ReadonlyArray<Facts>> {
  if (kind === "lmstudio") {
    const models = await lmStudio(endpoint, signal);
    if (models === null) throw bad(endpoint, "its models");
    return models.map((model) => {
      return {
        id: model.key,
        sizeBytes: model.size_bytes ?? null,
        parameters: model.params_string ?? null,
        contextMax: model.max_context_length ?? null,
        contextLoaded: model.loaded_instances?.[0]?.config?.context_length ?? null,
        tools: yesNo(model.capabilities?.trained_for_tool_use),
        vision: yesNo(model.capabilities?.vision),
      };
    });
  }
  const data = await v1(endpoint, signal);
  if (data === null) throw bad(endpoint, "its models");
  const props = kind === "llamacpp" ? await llamaProps(endpoint, signal) : null;
  return data.map((model) => ({
    id: model.id,
    sizeBytes: model.meta?.size ?? null,
    parameters: model.meta?.n_params == null ? null : `${(model.meta.n_params / 1e9).toFixed(1)}B`,
    contextMax: model.meta?.n_ctx_train ?? model.max_model_len ?? null,
    // vLLM's `max_model_len` is the most it will take, so it's what's loaded too.
    contextLoaded: props?.contextLoaded ?? model.max_model_len ?? null,
    tools: props?.tools ?? "unknown",
    vision: "unknown" as const,
  }));
}

export const openaiModels = async (endpoint: Endpoint, kind: Exclude<LocalServerKind, "ollama">, signal?: AbortSignal) => ({ models: (await facts(endpoint, kind, signal)).map(asModel), hidden: 0 });

export async function openaiModel(endpoint: Endpoint, kind: Exclude<LocalServerKind, "ollama">, name: string, signal?: AbortSignal) {
  const found = (await facts(endpoint, kind, signal)).find((model) => model.id === name);
  return found === undefined ? null : { tools: found.tools, contextMax: found.contextMax, contextLoaded: found.contextLoaded, thinks: false, vision: found.vision };
}

// History goes back as JSON a template can parse, even where the model wrote arguments that weren't.
const sentArguments = (text: string) => {
  try {
    JSON.parse(text);
    return text;
  } catch {
    return "{}";
  }
};

const toOpenai = (message: ChatMessage) => {
  switch (message.role) {
    case "system":
      return { role: "system", content: message.content };
    case "user":
      return {
        role: "user",
        content: message.images.length === 0 ? message.content : [...message.images.map((image) => ({ type: "image_url", image_url: { url: `data:${image.mimeType};base64,${image.base64}` } })), { type: "text", text: message.content }],
      };
    case "assistant":
      return {
        role: "assistant",
        content: message.content,
        ...(message.toolCalls.length === 0 ? {} : { tool_calls: message.toolCalls.map((call) => ({ id: call.id, type: "function", function: { name: call.name, arguments: sentArguments(call.arguments) } })) }),
      };
    case "tool":
      return { role: "tool", tool_call_id: message.callId, content: message.content };
  }
};

export const openaiChat =
  (endpoint: Endpoint, limits: Limits = GENERATION): Chat =>
  async function* (request, signal) {
    const body = {
      model: request.model,
      messages: request.messages.map(toOpenai),
      ...(request.tools.length === 0 ? {} : { tools: request.tools.map((tool) => ({ type: "function", function: tool })), tool_choice: "auto" }),
      stream: true,
      stream_options: { include_usage: true },
      max_tokens: request.maxTokens,
      ...(request.temperature === undefined ? {} : { temperature: request.temperature }),
      ...(request.schema === undefined ? {} : { response_format: { type: "json_schema", json_schema: { name: "answer", schema: request.schema } } }),
    };
    const reply = await send(endpoint, "POST", "/v1/chat/completions", body, limits, signal).catch((error: unknown) => {
      throw error instanceof LocalModelError && isOverflow(error.detail) ? new ContextOverflow(error.detail) : error;
    });
    if (reply.status === 404) throw new LocalModelError({ reason: "not_a_model_server", detail: `${endpoint.target.url} has no chat API.` });
    // A call's name and arguments may come over many chunks, matched by index.
    const calls = new Map<number, { id: string; name: string; arguments: string }>();
    let finish: string | null = null;
    let usage: { readonly prompt_tokens?: number | null | undefined; readonly completion_tokens?: number | null | undefined } | null = null;
    const end = () => {
      const toolCalls: ReadonlyArray<ToolCall> = [...calls.entries()].sort(([a], [b]) => a - b).map(([index, call]) => ({ id: call.id || `call_${index + 1}`, name: call.name, arguments: call.arguments }));
      return {
        _tag: "End" as const,
        toolCalls,
        finish: toolCalls.length > 0 ? ("tool_calls" as const) : finish === "length" ? ("length" as const) : finish === "stop" ? ("stop" as const) : ("other" as const),
        promptTokens: usage?.prompt_tokens ?? null,
        outputTokens: usage?.completion_tokens ?? null,
        outputMs: null,
      };
    };
    for await (const line of lines(reply.chunks)) {
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") {
        if (finish === null) break;
        yield end();
        return;
      }
      const event = decodeEvent(data);
      if (event._tag === "None") throw bad(endpoint, "its answer");
      if (event.value.error != null) {
        const said = JSON.stringify(event.value.error).slice(0, 300);
        throw isOverflow(said) ? new ContextOverflow(said) : new LocalModelError({ reason: "bad_response", detail: `${endpoint.target.url}: ${said}` });
      }
      if (event.value.usage) usage = event.value.usage;
      for (const choice of event.value.choices ?? []) {
        const delta = choice.delta;
        const thinking = delta?.reasoning_content ?? delta?.reasoning;
        if (thinking) yield { _tag: "Thinking", text: thinking };
        if (delta?.content) yield { _tag: "Text", text: delta.content };
        for (const part of delta?.tool_calls ?? []) {
          const index = part.index ?? Math.max(0, calls.size - (part.id ? 0 : 1));
          const call = calls.get(index) ?? { id: "", name: "", arguments: "" };
          calls.set(index, { id: call.id || (part.id ?? ""), name: call.name || (part.function?.name ?? ""), arguments: call.arguments + (part.function?.arguments ?? "") });
        }
        if (choice.finish_reason) finish = choice.finish_reason;
      }
    }
    // Some servers end the stream without `[DONE]` once they've said why they stopped.
    if (finish !== null) {
      yield end();
      return;
    }
    throw new LocalModelError({ reason: "bad_response", detail: `${endpoint.target.url} stopped partway through its answer.` });
  };
