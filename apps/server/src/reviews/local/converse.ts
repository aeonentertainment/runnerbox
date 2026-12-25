import * as Schema from "effect/Schema";
import { type Chat, type ChatMessage, ContextOverflow, type ToolCall } from "../../threads/provider/local/chat.ts";
import { makeBudget } from "../../threads/provider/local/context.ts";
import type { CodeReader } from "./code.ts";
import { TOOLS } from "./code.ts";
import { ANSWER_TOKENS, ANSWER_TRIES, CONTEXT_SHARE, REVIEW_TEMPERATURE, TOOL_STEP_TOKENS } from "./prompts.ts";

// Short conversations with a local model: a few steps in which it may read the code through the
// tools, then one structured answer, through the server's JSON schema where it has one, checked
// here either way. An answer that doesn't match is asked for once more, then given up as null.

export type Model = { readonly chat: Chat; readonly model: string; readonly contextSize: number; readonly signal: AbortSignal };

type Reply = { readonly content: string; readonly thinking: string; readonly toolCalls: ReadonlyArray<ToolCall>; readonly promptTokens: number | null };

async function complete(model: Model, messages: ReadonlyArray<ChatMessage>, options: { readonly tools: boolean; readonly maxTokens: number; readonly think: boolean; readonly schema?: unknown }): Promise<Reply> {
  let content = "";
  let thinking = "";
  for await (const chunk of model.chat({ model: model.model, messages, tools: options.tools ? TOOLS : [], contextSize: model.contextSize, maxTokens: options.maxTokens, think: options.think, temperature: REVIEW_TEMPERATURE, ...(options.schema === undefined ? {} : { schema: options.schema }) }, model.signal)) {
    if (chunk._tag === "Text") content += chunk.text;
    else if (chunk._tag === "Thinking") thinking += chunk.text;
    else return { content, thinking, toolCalls: chunk.toolCalls, promptTokens: chunk.promptTokens };
  }
  return { content, thinking, toolCalls: [], promptTokens: null };
}

const argumentsOf = (call: ToolCall): Record<string, unknown> => {
  try {
    const parsed: unknown = JSON.parse(call.arguments || "{}");
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? Object.fromEntries(Object.entries(parsed)) : {};
  } catch {
    return {};
  }
};

// The conversation so far: the system and the user's message, then up to `steps` turns of tool
// calls and their results. Tool steps don't think, which otherwise dominates their time. Stops
// early once the model calls nothing, or the conversation holds CONTEXT_SHARE of the context.
export async function gather(model: Model, code: CodeReader, system: string, user: string, steps: number): Promise<ReadonlyArray<ChatMessage>> {
  const budget = makeBudget(model.contextSize, TOOL_STEP_TOKENS);
  let messages: ReadonlyArray<ChatMessage> = [
    { role: "system", content: system },
    { role: "user", content: user, images: [] },
  ];
  for (let step = 0; step < steps; step += 1) {
    const fitted = budget.fit(messages, TOOLS);
    if ("overflow" in fitted) break;
    const reply = await complete(model, fitted.messages, { tools: true, maxTokens: TOOL_STEP_TOKENS, think: false }).catch((error: unknown) => {
      if (error instanceof ContextOverflow) return null;
      throw error;
    });
    if (reply === null) break;
    if (reply.promptTokens !== null) budget.calibrate(fitted.messages, TOOLS, reply.promptTokens);
    messages = [...messages, { role: "assistant", content: reply.content, thinking: "", toolCalls: reply.toolCalls }];
    if (reply.toolCalls.length === 0) break;
    for (const call of reply.toolCalls) {
      const result = await code.call(call.name, argumentsOf(call), model.signal);
      messages = [...messages, { role: "tool", callId: call.id, name: call.name, content: budget.fitResult(result, messages, TOOLS) }];
    }
    if (budget.estimate(messages, TOOLS) > model.contextSize * CONTEXT_SHARE) break;
  }
  return messages;
}

// The answer to `ask` after `messages`, as `schema` decodes it: given, the model's context too
// full to ask it, or none that could be read.
export type Answer<A> = { readonly _tag: "Given"; readonly value: A } | { readonly _tag: "Full" } | { readonly _tag: "None" };
const FULL = { _tag: "Full" } as const;
const NONE = { _tag: "None" } as const;

// `tokens` is the most the answer, and any thinking before it, may take.
export async function answer<S extends Schema.Top & { readonly DecodingServices: never }>(model: Model, messages: ReadonlyArray<ChatMessage>, ask: string, schema: S, think: boolean, tokens = ANSWER_TOKENS): Promise<Answer<S["Type"]>> {
  const json = Schema.toJsonSchemaDocument(schema).schema;
  const decode = Schema.decodeUnknownOption(schema);
  const budget = makeBudget(model.contextSize, tokens);
  const asked: ReadonlyArray<ChatMessage> = [...messages, { role: "user", content: ask, images: [] }];
  const fitted = budget.fit(asked, []);
  if ("overflow" in fitted) return FULL;
  for (let tries = 0; tries < ANSWER_TRIES; tries += 1) {
    const reply = await complete(model, fitted.messages, { tools: false, maxTokens: tokens, think, schema: json }).catch((error: unknown) => {
      if (error instanceof ContextOverflow) return null;
      throw error;
    });
    if (reply === null) return FULL;
    const decoded = decode(parseJson(reply.content));
    if (decoded._tag === "Some") return { _tag: "Given", value: decoded.value };
  }
  return NONE;
}

// The JSON in an answer, which a server without schemas may wrap in a fence or words.
function parseJson(text: string): unknown {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end < start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}
