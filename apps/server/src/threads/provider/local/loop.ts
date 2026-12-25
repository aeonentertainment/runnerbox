import { LocalModelError } from "@runnerbox/contracts";
import type { ProviderEvent, TurnImage } from "../ProviderAdapter.ts";
import { type Chat, type ChatMessage, ContextOverflow, type ToolCall, type ToolSpec } from "./chat.ts";
import { makeBudget } from "./context.ts";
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
// Tool calls run from one answer, and in a whole turn for each step it has.
export const MAX_CALLS_PER_ANSWER = 8;
export const CALLS_PER_STEP = 4;
// Times a request is trimmed again after its server refused it as too long.
const OVERFLOW_RETRIES = 3;
// A name as the thread logs it.
const MAX_LOGGED_NAME = 64;

const failed = (detail: string) => new LocalModelError({ reason: "bad_response", detail });
const tokens = (count: number) => count.toLocaleString("en-US");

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
  const tooBig = (needed: number) =>
    new LocalModelError({
      reason: "bad_response",
      detail: `This question, with the thread so far and the tools, needs about ${tokens(needed)} tokens, and ${turn.model} runs with ${tokens(turn.contextSize)} here, ${tokens(maxTokens)} of them kept for the answer. Ask in a new thread, or raise the context in Settings, Providers.`,
    });
  const needed = budget.estimate(messages, specs);
  if (needed > budget.limit) throw tooBig(needed);

  // One request and its answer, streamed to the thread as it comes. A server that refuses it as
  // too long gets it again trimmed harder, and none is ever left to cut it.
  const ask = async (offered: ReadonlyArray<ToolSpec>) => {
    for (let attempt = 0; ; attempt += 1) {
      const fitted = budget.fit(messages, offered);
      if ("overflow" in fitted) {
        const question = budget.estimate(messages.filter((message) => message.role !== "tool" && message.role !== "assistant"), offered);
        throw question > budget.limit ? tooBig(question) : failed(`The conversation outgrew ${turn.model}'s context of ${tokens(turn.contextSize)} tokens, even with every earlier tool result removed. Ask a narrower question in a new thread, or raise the context.`);
      }
      messages = fitted.messages;
      let content = "";
      let thinking = "";
      try {
        for await (const chunk of chat({ model: turn.model, messages, tools: offered, contextSize: turn.contextSize, maxTokens }, signal)) {
          if (chunk._tag === "End") {
            if (chunk.promptTokens !== null) budget.calibrate(messages, offered, chunk.promptTokens);
            // A server that filled its whole context may have cut the conversation to get there.
            if (chunk.promptTokens !== null && chunk.promptTokens + (chunk.outputTokens ?? 0) >= turn.contextSize) {
              throw failed(`${turn.model} filled its whole context of ${tokens(turn.contextSize)} tokens, so its server may have cut the conversation. Ask in a new thread, or raise the context.`);
            }
            return { content, thinking, end: chunk };
          }
          if (chunk._tag === "Thinking") thinking += chunk.text;
          else {
            content += chunk.text;
            emit({ _tag: "TextDelta", text: chunk.text });
          }
          if (content.length + thinking.length > MAX_REPLY_CHARS) throw failed(`${turn.model}'s answer passed ${tokens(MAX_REPLY_CHARS)} characters, so Runnerbox stopped it.`);
        }
      } catch (error) {
        // Only before anything was said: the request is sent again, with less in it.
        if (!(error instanceof ContextOverflow) || content !== "" || attempt >= OVERFLOW_RETRIES) {
          if (error instanceof ContextOverflow) throw failed(`${turn.model}'s server says the conversation is longer than its context of ${tokens(turn.contextSize)} tokens, even trimmed. Ask in a new thread, or raise the context.`);
          throw error;
        }
        budget.tighten();
        continue;
      }
      throw failed(`${turn.model}'s server stopped partway through its answer.`);
    }
  };

  // The tool's answer, or why it wasn't run, as the model reads it. A tool that refuses its
  // arguments answers with an error the model can act on.
  const run = async (call: ToolCall) => {
    const parsed = parseArguments(call);
    emit({ _tag: "ToolCall", name: call.name.slice(0, MAX_LOGGED_NAME), input: parsed.ok ? parsed.input : { arguments: call.arguments.slice(0, 200) } });
    if (!allowed.has(call.name)) return `Error: ${call.name.slice(0, MAX_LOGGED_NAME)} isn't a tool you have in this turn. You have: ${specs.map((tool) => tool.name).join(", ")}.`;
    if (!parsed.ok) return `Error: your arguments for ${call.name} weren't a JSON object (${parsed.why}). Call it again with a JSON object.`;
    const result = await tools.call(call.name, parsed.input);
    return result.isError ? `Error: ${result.text}` : result.text;
  };

  const maxCalls = turn.maxSteps * CALLS_PER_STEP;
  let calls = 0;
  for (let step = 0; ; step += 1) {
    const last = step >= turn.maxSteps || calls >= maxCalls;
    if (last) messages = [...messages, { role: "user", content: `You've used all your tool calls for this question. Answer now from what you have.`, images: [] }];
    const { content, thinking, end } = await ask(last ? [] : specs);
    const said = content.trim() !== "";
    if (said) emit({ _tag: "Text", text: content });
    if (end.finish === "length" && end.toolCalls.length === 0) throw failed(`${turn.model}'s answer reached its limit of ${tokens(maxTokens)} tokens and was cut off.`);
    if (end.toolCalls.length === 0 || last) {
      if (said) return;
      // The last answer must say something: words before a tool call aren't an answer, and an
      // ending with nothing in it is a failure the owner should see, not a turn that completed.
      throw failed(
        end.toolCalls.length > 0
          ? `${turn.model} kept calling tools after its last step and gave no answer.`
          : calls > 0
            ? `${turn.model} used its tools, then gave no answer.`
            : thinking.trim() !== ""
              ? `${turn.model} only thought it over and gave no answer.`
              : `${turn.model} ended without saying anything${end.finish === "other" ? ", and its server didn't say why" : ""}.`,
      );
    }
    // Only so many calls run from one answer, and in a turn; the model is told what didn't.
    const room = Math.min(MAX_CALLS_PER_ANSWER, maxCalls - calls);
    const running = end.toolCalls.slice(0, room);
    const skipped = end.toolCalls.length - running.length;
    messages = [...messages, { role: "assistant", content, thinking, toolCalls: running }];
    for (const [index, call] of running.entries()) {
      calls += 1;
      const answer = await run(call);
      const note = skipped > 0 && index === running.length - 1 ? `\n[Runnerbox ran only the first ${running.length} of the ${end.toolCalls.length} calls in that answer.]` : "";
      messages = [...messages, { role: "tool", callId: call.id, name: call.name, content: budget.fitResult(answer, messages, specs) + note }];
    }
  }
}
