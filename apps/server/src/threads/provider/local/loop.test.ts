import assert from "node:assert/strict";
import { test } from "node:test";
import { LocalModelError } from "@runnerbox/contracts";
import * as Schema from "effect/Schema";
import { startFakeModelServer } from "../../../testing/fakeModelServer.ts";
import type { ProviderEvent } from "../ProviderAdapter.ts";
import { resolveTarget } from "./address.ts";
import { type Chat, type ChatChunk, type ChatMessage, type ChatRequest, ContextOverflow, isOverflow } from "./chat.ts";
import { makeBudget } from "./context.ts";
import { runLoop } from "./loop.ts";
import { ollamaChat } from "./ollama.ts";

// What a test reads of a request to Ollama.
const OllamaBody = Schema.Struct({ truncate: Schema.optional(Schema.Boolean), shift: Schema.optional(Schema.Boolean), messages: Schema.Array(Schema.Struct({ role: Schema.String, content: Schema.String })) });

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
  const results = Array.from({ length: 5 }, (_, index): ChatMessage => ({ role: "tool", callId: `call_${index}`, name: "read_log", content: "7".repeat(4_000) }));
  const fitted = budget.fit([{ role: "system", content: "You read CI." }, { role: "user", content: "Why?", images: [] }, ...results], []);
  assert.ok(!("overflow" in fitted));
  assert.equal(fitted.removed, 4);
  const kept = fitted.messages.filter((message) => message.role === "tool").map((message) => message.content);
  assert.deepEqual(kept.map((content) => content.startsWith("[Runnerbox removed this tool result, 4000 characters, to keep the conversation inside the model's context")), [true, true, true, true, false]);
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

// Six calls in one answer, each to a log of timestamps and hex, which tokenizes near a character a token.
const denseLog = (lines: number) => Array.from({ length: lines }, (_, index) => `2026-12-25T03:11:${String(index % 60).padStart(2, "0")}.1234567Z 0x${((index * 2654435761) >>> 0).toString(16)} 12.${index}ms`).join("\n");

test("on Ollama, six dense tool results stay inside the context, the question survives, and Ollama is told never to cut or shift", async () => {
  const fake = await startFakeModelServer({ dialect: "ollama", countsContext: true, answerFor: (body) => (JSON.stringify(body).includes('"role":"tool"') ? [{ text: "It was the code." }] : Array.from({ length: 6 }, () => ({ tool: "read_log", arguments: "{}" }))) });
  try {
    const target = await resolveTarget(fake.url, false);
    assert.ok(!(target instanceof LocalModelError));
    const events: Array<ProviderEvent> = [];
    const logs = { ...tools, call: async () => ({ text: denseLog(500), isError: false }) };
    await runLoop({ ...turn, contextSize: 32_768, prompt: `Why did this job fail? ${"The runner was ready and the job started on time. ".repeat(100)}` }, ollamaChat({ target, apiKey: null }, false), logs, (event) => events.push(event), new AbortController().signal);
    const sent = fake.chats().map((body) => Schema.decodeUnknownSync(OllamaBody)(body));
    assert.ok(sent.every((body) => body.truncate === false && body.shift === false), "Ollama is told never to cut or shift");
    assert.deepEqual(fake.requests.filter((request) => request.path === "refused"), [], "the estimate kept every request inside the context");
    const answered = sent.at(-1)!;
    assert.ok(answered.messages.some((message) => message.role === "user" && message.content.startsWith("Why did this job fail?")), "the question is still there");
    assert.deepEqual(events.at(-1), { _tag: "Text", text: "It was the code." });
  } finally {
    await fake.close();
  }
});

test("text that tokenizes densely, such as CJK, is counted so, and a question too long for the context is refused", async () => {
  const { chat, requests } = scripted(0);
  const refused = await runLoop({ ...turn, contextSize: 32_768, prompt: "日本語のログ出力です。".repeat(6000).slice(0, 55_000) }, chat, tools, () => {}, new AbortController().signal).then(
    () => null,
    (error: unknown) => error,
  );
  assert.ok(refused instanceof LocalModelError && /needs about/.test(refused.detail));
  assert.equal(requests.length, 0);
});

test("one answer runs at most 8 calls and a turn 4 a step, and the model is told what didn't run", async () => {
  let ran = 0;
  const requests: Array<ChatRequest> = [];
  const chat: Chat = async function* (request) {
    requests.push(request);
    yield { _tag: "End", toolCalls: request.tools.length === 0 ? [] : Array.from({ length: 3000 }, (_, index) => ({ id: `call_${index}`, name: "read_log", arguments: "{}" })), finish: "tool_calls", promptTokens: null, outputTokens: null, outputMs: null };
  };
  const counted = { ...tools, call: async () => ((ran += 1), { text: "ok", isError: false }) };
  const ended = await runLoop({ ...turn, contextSize: 131_072, maxSteps: 3 }, chat, counted, () => {}, new AbortController().signal).then(
    () => null,
    (error: unknown) => error,
  );
  assert.equal(ran, 12, "3 steps of 4");
  assert.match(String(requests[1]?.messages.at(-1)?.content), /ran only the first 8 of the 3000 calls/);
  assert.ok(ended instanceof LocalModelError && /used its tools, then gave no answer/.test(ended.detail), "an ending with nothing said fails, and says why");
});

test("a tool that refuses its arguments answers the model, and the turn goes on", async () => {
  const { chat, requests } = scripted(1);
  const refusing = { ...tools, call: async () => ({ text: "Invalid params: days must be at most 90", isError: true }) };
  await runLoop(turn, chat, refusing, () => {}, new AbortController().signal);
  assert.equal(requests.at(-1)?.messages.at(-1)?.content, "Error: Invalid params: days must be at most 90");
});

test("an answer with nothing in it fails the turn and says what happened", async () => {
  const ending = (chunks: ReadonlyArray<ChatChunk>): Chat =>
    async function* () {
      yield* chunks;
    };
  const end: ChatChunk = { _tag: "End", toolCalls: [], finish: "stop", promptTokens: null, outputTokens: null, outputMs: null };
  const outcome = (chat: Chat) => runLoop(turn, chat, tools, () => {}, new AbortController().signal).then(() => "completed", (error: unknown) => (error instanceof LocalModelError ? error.detail : "threw"));
  assert.equal(await outcome(ending([end])), "example-model ended without saying anything.");
  assert.equal(await outcome(ending([{ _tag: "Thinking", text: "Hmm." }, end])), "example-model only thought it over and gave no answer.");
  // Words before a tool call aren't the answer: the ending after it must say something.
  let asked = 0;
  const lookThenNothing: Chat = async function* () {
    asked += 1;
    if (asked === 1) {
      yield { _tag: "Text", text: "Let me look." };
      yield { ...end, toolCalls: [{ id: "call_1", name: "read_log", arguments: "{}" }], finish: "tool_calls" };
    } else yield end;
  };
  assert.equal(await outcome(lookThenNothing), "example-model used its tools, then gave no answer.");
  assert.ok(isOverflow("the prompt is longer than the context length (40210 > 32768)"), "Ollama 0.40.26's words for a chat too long");
});

test("a request the server refuses as too long is sent again with less in it, and one that never fits says so", async () => {
  const sizes: Array<number> = [];
  const refusing = (times: number): Chat =>
    async function* (request) {
      sizes.push(request.messages.filter((message) => message.role === "tool" && !message.content.startsWith("[Runnerbox removed")).length);
      if (sizes.length > 1 && sizes.length <= times + 1) throw new ContextOverflow("the input length exceeds the context length");
      if (sizes.length === 1) yield { _tag: "End", toolCalls: Array.from({ length: 4 }, (_, index) => ({ id: `call_${index}`, name: "read_log", arguments: "{}" })), finish: "tool_calls", promptTokens: null, outputTokens: null, outputMs: null };
      else {
        yield { _tag: "Text", text: "Answer." };
        yield { _tag: "End", toolCalls: [], finish: "stop", promptTokens: null, outputTokens: null, outputMs: null };
      }
    };
  const logs = { ...tools, call: async () => ({ text: denseLog(120), isError: false }) };
  await runLoop({ ...turn, contextSize: 32_768 }, refusing(2), logs, () => {}, new AbortController().signal);
  assert.equal(sizes.length, 4, "refused twice, then taken");
  assert.ok(sizes.at(-1)! < 4, "each retry counts more cautiously, until older results are trimmed to fit");
  sizes.length = 0;
  const never = await runLoop({ ...turn, contextSize: 32_768 }, refusing(10), logs, () => {}, new AbortController().signal).then(
    () => null,
    (error: unknown) => error,
  );
  assert.ok(never instanceof LocalModelError && /longer than its context/.test(never.detail));
});
