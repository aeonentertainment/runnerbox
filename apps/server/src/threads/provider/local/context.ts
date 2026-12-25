import type { ChatMessage, ToolSpec } from "./chat.ts";

// Keeps every request inside the model's context, so no server ever cuts it without saying so.
// Tokens are estimated from the text, cautiously, and the estimate grows when a server counts
// more than it guessed or refuses a request as too long. What doesn't fit goes oldest tool result
// first, each replaced by a note the model reads; when the question alone doesn't fit, the turn
// says so instead.

const MESSAGE_OVERHEAD = 8;
// Tokenizers split digits, punctuation, hex and most non-Latin text into a token a character or
// close to it, and words into a few characters each. A space before a word joins that word.
const PIECES = /[A-Za-z]+|\s+|[^A-Za-z\s]/g;
export function textTokens(text: string) {
  let tokens = 0;
  for (const [piece] of text.matchAll(PIECES)) {
    if (/^[A-Za-z]/.test(piece)) tokens += Math.ceil(piece.length / 4);
    else if (/^\s/.test(piece)) tokens += piece === " " ? 0 : 1;
    else tokens += 1;
  }
  return tokens;
}
// Each message's estimate before scaling, kept, since a turn's history is estimated many times.
const known = new WeakMap<object, number>();
// What one image costs varies by model; this is more than most take.
const IMAGE_TOKENS = 1500;

export const removedNote = (chars: number) => `[Runnerbox removed this tool result, ${chars} characters, to keep the conversation inside the model's context. Call the tool again if you need it.]`;
export const cutNote = (shown: number, chars: number) => `\n[Runnerbox cut this tool result to fit the model's context: the first ${shown} of ${chars} characters are above.]`;

const messageText = (message: ChatMessage) => {
  switch (message.role) {
    case "assistant":
      return [message.content, message.thinking, ...message.toolCalls.flatMap((call) => [call.name, call.arguments])].join(" ");
    case "tool":
      return `${message.name} ${message.content}`;
    default:
      return message.content;
  }
};
const rawTokens = (message: ChatMessage) => {
  const cached = known.get(message);
  if (cached !== undefined) return cached;
  const tokens = textTokens(messageText(message)) + MESSAGE_OVERHEAD + (message.role === "user" ? message.images.length * IMAGE_TOKENS : 0);
  known.set(message, tokens);
  return tokens;
};

export type Fitted = { readonly messages: ReadonlyArray<ChatMessage>; readonly removed: number } | { readonly overflow: number };

export function makeBudget(contextSize: number, maxTokens: number) {
  // Grows when a server counts more than the estimate, or refuses a request as too long.
  let scale = 1;
  // What a request may hold, leaving room for the answer.
  const limit = contextSize - maxTokens;
  const messageTokens = (message: ChatMessage) => Math.ceil(rawTokens(message) * scale);
  const toolTokens = (tools: ReadonlyArray<ToolSpec>) => (tools.length === 0 ? 0 : Math.ceil(textTokens(JSON.stringify(tools)) * scale));
  const estimate = (messages: ReadonlyArray<ChatMessage>, tools: ReadonlyArray<ToolSpec>) => messages.reduce((sum, message) => sum + messageTokens(message), toolTokens(tools));

  return {
    limit,
    estimate,
    // Cuts one tool result to a quarter of what's left for the conversation, at a token boundary
    // the estimate agrees with, with a note saying so.
    fitResult: (text: string, messages: ReadonlyArray<ChatMessage>, tools: ReadonlyArray<ToolSpec>) => {
      const room = Math.max(200, Math.floor((limit - estimate(messages, tools)) / 4));
      if (Math.ceil(textTokens(text) * scale) <= room) return text;
      let low = 0;
      // No letter takes less than a quarter of a token, so more characters than this never fit.
      let high = Math.min(text.length, room * 4);
      while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        if (Math.ceil(textTokens(text.slice(0, middle)) * scale) <= room) low = middle;
        else high = middle - 1;
      }
      return text.slice(0, low) + cutNote(low, text.length);
    },
    // A server's count of a prompt it read. Only ever makes the estimate more cautious, since a
    // server that reuses a cached prefix may count less than it read.
    calibrate: (messages: ReadonlyArray<ChatMessage>, tools: ReadonlyArray<ToolSpec>, promptTokens: number) => {
      const estimated = estimate(messages, tools);
      if (promptTokens > estimated) scale *= (promptTokens / estimated) * 1.05;
    },
    // A server refused the last request as too long: count everything a third larger from now on.
    tighten: () => {
      scale *= 1.35;
    },
    fit: (messages: ReadonlyArray<ChatMessage>, tools: ReadonlyArray<ToolSpec>): Fitted => {
      let total = estimate(messages, tools);
      if (total <= limit) return { messages, removed: 0 };
      const kept = [...messages];
      let removed = 0;
      for (let index = 0; index < kept.length && total > limit; index += 1) {
        const message = kept[index]!;
        if (message.role !== "tool" || message.content.startsWith("[Runnerbox removed")) continue;
        const replaced = { ...message, content: removedNote(message.content.length) };
        total += messageTokens(replaced) - messageTokens(message);
        kept[index] = replaced;
        removed += 1;
      }
      return total <= limit ? { messages: kept, removed } : { overflow: total };
    },
  };
}

export type Budget = ReturnType<typeof makeBudget>;
