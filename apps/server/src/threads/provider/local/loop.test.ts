import assert from "node:assert/strict";
import { test } from "node:test";
import { LocalModelError } from "@runnerbox/contracts";
import type { ProviderEvent } from "../ProviderAdapter.ts";
import type { Chat, ChatMessage, ChatRequest } from "./chat.ts";
import { makeBudget } from "./context.ts";
import { runLoop } from "./loop.ts";

// A model that calls `read_log` until told it has no tools left, and the requests it was sent.
const scripted = (calls: number) => {
  const requests: Array<ChatRequest> = [];
  const chat: Chat = async function* (request) {
    requests.push(request);
    const call = request.tools.length > 0 && requests.length <= calls;
    if (!call) yield { _tag: "Text", text: "Answer." };
    yield { _tag: "End", toolCalls: call ? [{ id: `call_${requests.length}`, name: "read_log", arguments: "{}" }] : [], finish: call ? "tool_calls" : "stop", promptTokens: null, outputTokens: null, outputMs: null };
  };
  return { chat, requests };
};
// Each call returns a long log, so a few fill an 8k context.
const tools = { list: async () => [{ name: "read_log", description: "A job's log.", parameters: { type: "object" } }], call: async () => ({ text: "x".repeat(4_000), isError: false }) };
const turn = { model: "example-model", contextSize: 8_192, systemPrompt: "You read CI.", prompt: "Why did it fail?", images: [], allowedTools: ["read_log"], maxSteps: 12 };

test("when tool results outgrow the context, the oldest go first, each replaced by a note the model reads", () => {
  const budget = makeBudget(8_192, 2_048);
  const results = Array.from({ length: 5 }, (_, index): ChatMessage => ({ role: "tool", callId: `call_${index}`, name: "read_log", content: "x".repeat(4_000) }));
  const fitted = budget.fit([{ role: "system", content: "You read CI." }, { role: "user", content: "Why?", images: [] }, ...results], []);
  assert.ok(!("overflow" in fitted));
  assert.equal(fitted.removed, 2);
  const kept = fitted.messages.filter((message) => message.role === "tool").map((message) => message.content);
  assert.deepEqual(kept.map((content) => content.startsWith("[Runnerbox removed this tool result, 4000 characters, to keep the conversation inside the model's context")), [true, true, false, false, false]);
});

test("a long run of tool calls stays inside the context and still ends in an answer", async () => {
  const { chat, requests } = scripted(6);
  const events: Array<ProviderEvent> = [];
  await runLoop(turn, chat, tools, (event) => events.push(event), new AbortController().signal);
  assert.equal(requests.length, 7);
  assert.deepEqual(events.at(-1), { _tag: "Text", text: "Answer." });
});

test("a question that doesn't fit the context alone is refused before anything is sent, saying what it needs", async () => {
  const { chat, requests } = scripted(0);
  const refused = await runLoop({ ...turn, prompt: "y".repeat(40_000) }, chat, tools, () => {}, new AbortController().signal).then(
    () => null,
    (error: unknown) => error,
  );
  assert.ok(refused instanceof LocalModelError);
  assert.match(refused.detail, /needs about [\d,]+ tokens, and example-model runs with 8,192 here/);
  assert.equal(requests.length, 0);
});

test("a model that keeps calling tools gets its steps, then one request without tools for the answer", async () => {
  const { chat, requests } = scripted(100);
  await runLoop({ ...turn, contextSize: 131_072, maxSteps: 3 }, chat, tools, () => {}, new AbortController().signal);
  assert.deepEqual(requests.map((request) => request.tools.length), [1, 1, 1, 0]);
});
