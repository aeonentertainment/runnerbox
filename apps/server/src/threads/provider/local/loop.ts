import { LocalModelError } from "@runnerbox/contracts";
import type { ProviderEvent, TurnImage } from "../ProviderAdapter.ts";
import type { Chat, ChatMessage, ToolCall, ToolSpec } from "./chat.ts";
import { cutNote, makeBudget } from "./context.ts";
import type { McpTools } from "./mcpTools.ts";

// A local model's agent loop: ask the model, run the tool calls it makes that this turn allows,
// hand back the results, until it answers without a call or runs out of steps. It knows nothing of
// threads or reviews: what it may use comes in `LoopTurn`.

export type LoopTurn = {
  readonly model: string;
  readonly contextSize: number;
  readonly systemPrompt: string;
  readonly prompt: string;
  readonly images: ReadonlyArray<TurnImage>;
  // The tools this turn allows. The model sees only these, and any other it names isn't run.
  readonly allowedTools: ReadonlyArray<string>;
  // Requests that may call tools; one more, without tools, then asks for the answer.
  readonly maxSteps: number;
};

// The most one answer may say, in characters, whatever the server's own limit.
export const MAX_REPLY_CHARS = 200_000;
// The most tokens one answer may take: a quarter of the context, at most 8k.
export const maxTokensFor = (contextSize: number) => Math.min(8192, Math.floor(contextSize / 4));

const failed = (detail: string) => new LocalModelError({ reason: "bad_response", detail });

// The arguments a call carries, when they're a JSON object.
function parseArguments(call: ToolCall): { readonly ok: true; readonly input: Record<string, unknown> } | { readonly ok: false; readonly why: string } {
  if (call.arguments.trim() === "") return { ok: true, input: {} };
  try {
    const parsed: unknown = JSON.parse(call.arguments);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) return { ok: true, input: Object.fromEntries(Object.entries(parsed)) };
    return { ok: false, why: "they're JSON but not an object" };
  } catch (error) {
    return { ok: false, why: error instanceof Error ? error.message : "they aren't JSON" };
  }
}

export async function runLoop(turn: LoopTurn, chat: Chat, tools: McpTools, emit: (event: ProviderEvent) => void, signal: AbortSignal) {
  const maxTokens = maxTokensFor(turn.contextSize);
  const budget = makeBudget(turn.contextSize, maxTokens);
  const allowed = new Set(turn.allowedTools);
  const specs: ReadonlyArray<ToolSpec> = (await tools.list()).filter((tool) => allowed.has(tool.name));
  let messages: ReadonlyArray<ChatMessage> = [
    { role: "system", content: turn.systemPrompt },
    { role: "user", content: turn.prompt, images: turn.images },
  ];
  const needed = budget.estimate(messages, specs);
  if (needed > budget.limit) {
    throw new LocalModelError({
      reason: "bad_response",
      detail: `This question, with the thread so far and the tools, needs about ${needed.toLocaleString("en-US")} tokens, and ${turn.model} runs with ${turn.contextSize.toLocaleString("en-US")} here, ${maxTokens.toLocaleString("en-US")} of them kept for the answer. Ask in a new thread, or raise the context in Settings, Providers.`,
    });
  }

  // One request and its answer, streamed to the thread as it comes.
  const ask = async (offered: ReadonlyArray<ToolSpec>) => {
    const fitted = budget.fit(messages, offered);
    if ("overflow" in fitted) throw failed(`The conversation outgrew ${turn.model}'s context of ${turn.contextSize.toLocaleString("en-US")} tokens, even with every earlier tool result removed. Ask a narrower question in a new thread, or raise the context.`);
    messages = fitted.messages;
    let content = "";
    let thinking = "";
    for await (const chunk of chat({ model: turn.model, messages, tools: offered, contextSize: turn.contextSize, maxTokens }, signal)) {
      if (chunk._tag === "End") {
        if (chunk.promptTokens !== null) budget.calibrate(messages, offered, chunk.promptTokens);
        // A server that filled its whole context may have cut the conversation to get there.
        if (chunk.promptTokens !== null && chunk.promptTokens + (chunk.outputTokens ?? 0) >= turn.contextSize) {
          throw failed(`${turn.model} filled its whole context of ${turn.contextSize.toLocaleString("en-US")} tokens, so its server may have cut the conversation. Ask in a new thread, or raise the context.`);
        }
        return { content, thinking, end: chunk };
      }
      if (chunk._tag === "Thinking") thinking += chunk.text;
      else {
        content += chunk.text;
        emit({ _tag: "TextDelta", text: chunk.text });
      }
      if (content.length + thinking.length > MAX_REPLY_CHARS) throw failed(`${turn.model}'s answer passed ${MAX_REPLY_CHARS.toLocaleString("en-US")} characters, so Runnerbox stopped it.`);
    }
    throw failed(`${turn.model}'s server stopped partway through its answer.`);
  };

  // The tool's answer, or why it wasn't run, as the model reads it.
  const run = async (call: ToolCall) => {
    const parsed = parseArguments(call);
    emit({ _tag: "ToolCall", name: call.name, input: parsed.ok ? parsed.input : { arguments: call.arguments.slice(0, 200) } });
    if (!allowed.has(call.name)) return `Error: ${call.name} isn't a tool you have in this turn. You have: ${specs.map((tool) => tool.name).join(", ")}.`;
    if (!parsed.ok) return `Error: your arguments for ${call.name} weren't a JSON object (${parsed.why}). Call it again with a JSON object.`;
    const result = await tools.call(call.name, parsed.input);
    return result.isError ? `Error: ${result.text}` : result.text;
  };

  for (let step = 0; ; step += 1) {
    const last = step >= turn.maxSteps;
    if (last) messages = [...messages, { role: "user", content: `You've used all ${turn.maxSteps} tool steps for this question. Answer now from what you have.`, images: [] }];
    const { content, thinking, end } = await ask(last ? [] : specs);
    if (content.trim() !== "") emit({ _tag: "Text", text: content });
    if (end.finish === "length" && end.toolCalls.length === 0) throw failed(`${turn.model}'s answer reached its limit of ${maxTokens.toLocaleString("en-US")} tokens and was cut off.`);
    if (end.toolCalls.length === 0 || last) return;
    messages = [...messages, { role: "assistant", content, thinking, toolCalls: end.toolCalls }];
    for (const call of end.toolCalls) {
      const text = await run(call);
      const most = budget.toolChars(messages, specs);
      messages = [...messages, { role: "tool", callId: call.id, name: call.name, content: text.length > most ? text.slice(0, most) + cutNote(most, text.length) : text }];
    }
  }
}
