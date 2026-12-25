import type { ChatMessage, ToolSpec } from "./chat.ts";

// Keeps every request inside the model's context, so no server ever cuts it without saying so.
// Tokens are estimated from characters, cautiously, and the estimate grows when a server counts
// more than it guessed. What doesn't fit goes oldest tool result first, each replaced by a note
// the model reads; when the question alone doesn't fit, the turn says so instead.

// Tool results are JSON, which takes more tokens per character than prose.
const START_CHARS_PER_TOKEN = 2.5;
const MESSAGE_OVERHEAD = 8;
// What one image costs varies by model; this is more than most take.
const IMAGE_TOKENS = 1500;

export const removedNote = (chars: number) => `[Runnerbox removed this tool result, ${chars} characters, to keep the conversation inside the model's context. Call the tool again if you need it.]`;
export const cutNote = (shown: number, chars: number) => `\n[Runnerbox cut this tool result to fit the model's context: the first ${shown} of ${chars} characters are above.]`;

const messageChars = (message: ChatMessage) => {
  switch (message.role) {
    case "assistant":
      return message.content.length + message.thinking.length + message.toolCalls.reduce((sum, call) => sum + call.name.length + call.arguments.length + 16, 0);
    case "tool":
      return message.content.length + message.name.length;
    default:
      return message.content.length;
  }
};

export type Fitted = { readonly messages: ReadonlyArray<ChatMessage>; readonly removed: number } | { readonly overflow: number };

export function makeBudget(contextSize: number, maxTokens: number) {
  let charsPerToken = START_CHARS_PER_TOKEN;
  // What a request may hold, leaving room for the answer.
  const limit = contextSize - maxTokens;
  const tokensOf = (chars: number) => Math.ceil(chars / charsPerToken);
  const messageTokens = (message: ChatMessage) => tokensOf(messageChars(message)) + MESSAGE_OVERHEAD + (message.role === "user" ? message.images.length * IMAGE_TOKENS : 0);
  const toolTokens = (tools: ReadonlyArray<ToolSpec>) => (tools.length === 0 ? 0 : tokensOf(JSON.stringify(tools).length));
  const estimate = (messages: ReadonlyArray<ChatMessage>, tools: ReadonlyArray<ToolSpec>) => messages.reduce((sum, message) => sum + messageTokens(message), toolTokens(tools));

  return {
    limit,
    estimate,
    // The most characters one tool result may keep: a quarter of what's left for the conversation.
    toolChars: (messages: ReadonlyArray<ChatMessage>, tools: ReadonlyArray<ToolSpec>) => Math.max(500, Math.floor(((limit - estimate(messages, tools)) / 4) * charsPerToken)),
    // A server's count of a prompt it read. Only ever makes the estimate more cautious, since a
    // server that reuses a cached prefix may count less than it read.
    calibrate: (messages: ReadonlyArray<ChatMessage>, tools: ReadonlyArray<ToolSpec>, promptTokens: number) => {
      const estimated = estimate(messages, tools);
      if (promptTokens > estimated) charsPerToken = Math.max(1, (charsPerToken * estimated) / promptTokens);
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
