import assert from "node:assert/strict";
import { test } from "node:test";
import type { LocalModel } from "@runnerbox/contracts";
import { bestModel, fitWords, modelFacts, testWords } from "./localModelWords.ts";

const GiB = 2 ** 30;
const host = (memory: number, ci = 0) => ({ name: "example", memory: memory * GiB, ci: ci * GiB });
const model = (id: string, sizeBytes: number, more: Partial<LocalModel> = {}): LocalModel => ({ id, sizeBytes, parameters: null, contextMax: 131_072, contextLoaded: null, contextRuns: 32_768, tools: "yes", unusable: null, kvBytesPerToken: 49_152, ...more });

test("the model picked first is the largest that fits this machine and can use tools", () => {
  const models = [model("big", 40e9), model("mid", 13.8e9), model("small", 5e9), model("no-tools", 20e9, { tools: "no", unusable: "x" })];
  assert.equal(bestModel(models, host(48))?.id, "mid");
  assert.equal(bestModel(models, host(48, 30))?.id, "small", "never one that fits only by taking CI's memory");
  assert.equal(bestModel(models, host(8))?.id, "small", "nothing fits: the smallest");
  assert.equal(bestModel(models, null)?.id, "big", "a server elsewhere: no memory to judge by");
});

test("whether it fits is said, roughly, by the machine's name and beside CI, only for a server on it", () => {
  assert.equal(fitWords(model("mid", 13.8e9), 32_768, host(48)), "fits in example's 48 GB");
  assert.equal(fitWords(model("mid", 13.8e9), 32_768, host(48, 16)), "fits in example's 48 GB beside 16 GB for CI");
  assert.equal(fitWords(model("big", 40e9), 32_768, host(48, 16)), "needs about 39 GB, example has 32 GB CI leaves free: it may be slow or fail");
  assert.equal(fitWords(model("mid", 13.8e9), 32_768, null), null);
  assert.equal(fitWords((({ kvBytesPerToken: _, ...rest }) => rest)(model("mid", 13.8e9)), 32_768, host(48)), null, "a server that doesn't say what its layers hold: nothing about fit");
  assert.equal(modelFacts(model("mid", 13.8e9, { parameters: "20.9B" }), host(48)), "13.8 GB · 20.9B · 32k context, up to 131k · fits in example's 48 GB");
  assert.equal(modelFacts(model("mid", 13.8e9), host(48), 131_072), "13.8 GB · 131k context · fits in example's 48 GB", "the line follows the Context setting");
});

test("a test is judged for the owner: works, works but slowly, or doesn't use its tool", () => {
  assert.deepEqual(testWords({ firstTokenMs: 300, tokensPerSecond: 30, calledTool: true }), { works: true, text: "Works. First word in 0.3 s, 30 tokens a second." });
  assert.match(testWords({ firstTokenMs: 9000, tokensPerSecond: 4, calledTool: true }).text, /^Works, but an answer may take minutes\./);
  assert.equal(testWords({ firstTokenMs: 300, tokensPerSecond: 30, calledTool: false }).works, false);
});
