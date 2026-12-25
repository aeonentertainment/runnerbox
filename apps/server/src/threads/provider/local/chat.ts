import type { TurnImage } from "../ProviderAdapter.ts";

// One conversation with a model, in the shape the loop keeps and each server's dialect translates.

// `arguments` stays the text the model wrote, so arguments that aren't JSON can be told apart.
export type ToolCall = { readonly id: string; readonly name: string; readonly arguments: string };

export type ChatMessage =
  | { readonly role: "system"; readonly content: string }
  | { readonly role: "user"; readonly content: string; readonly images: ReadonlyArray<TurnImage> }
  // `thinking` goes back to a server that wants a model's reasoning with its tool calls.
  | { readonly role: "assistant"; readonly content: string; readonly thinking: string; readonly toolCalls: ReadonlyArray<ToolCall> }
  | { readonly role: "tool"; readonly callId: string; readonly name: string; readonly content: string };

export type ToolSpec = { readonly name: string; readonly description: string; readonly parameters: unknown };

// `contextSize` is set per request only where the server takes it (Ollama); elsewhere it's the
// server's own, which the loop budgets for. `maxTokens` bounds the answer. `schema`, a JSON schema,
// asks for an answer that matches it, where the server takes one; the caller checks it either way.
// `think` turns a reasoning model's thinking off or on for one request, where the server takes it.
// `temperature` sets how much the model varies its answer; left out, the model's own default holds.
export type ChatRequest = {
  readonly model: string;
  readonly messages: ReadonlyArray<ChatMessage>;
  readonly tools: ReadonlyArray<ToolSpec>;
  readonly contextSize: number;
  readonly maxTokens: number;
  readonly schema?: unknown;
  readonly think?: boolean;
  readonly temperature?: number;
};

// What a server streams back. `End` closes each answer, with the tool calls it asked for and the
// counts the server gave: `promptTokens` is the whole prompt it read, when it says.
export type ChatChunk =
  | { readonly _tag: "Text"; readonly text: string }
  | { readonly _tag: "Thinking"; readonly text: string }
  | { readonly _tag: "End"; readonly toolCalls: ReadonlyArray<ToolCall>; readonly finish: "stop" | "length" | "tool_calls" | "other"; readonly promptTokens: number | null; readonly outputTokens: number | null; readonly outputMs: number | null };

export type Chat = (request: ChatRequest, signal: AbortSignal) => AsyncIterable<ChatChunk>;

// A server refused a request as longer than its context. The loop tightens its estimate and trims
// again; it never lets a server cut the conversation itself.
export class ContextOverflow extends Error {}

// How each server words that refusal: Ollama with `truncate: false` ("the prompt is longer than the
// context length" for chat, "the input length exceeds the context length" elsewhere), llama.cpp
// ("the request exceeds the available context size", `exceed_context_size_error`), vLLM ("This
// model's maximum context length is N tokens").
const OVERFLOW = /exceeds? (the )?(available |maximum )?context|longer than the context|context (length|size|window) (is )?exceeded|maximum context length|exceed_context_size|too many tokens|prompt is too long/i;
export const isOverflow = (text: string) => OVERFLOW.test(text);
