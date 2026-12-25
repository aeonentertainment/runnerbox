import assert from "node:assert/strict";
import { test } from "node:test";
import { kvCache } from "./kvCache.ts";

const GB = 2 ** 30;
const at32k = (cache: ReturnType<typeof kvCache>) => (cache === null ? null : (cache.perToken * 32_768 + cache.fixed) / GB);

test("a context cache is counted per layer: sliding-window layers keep their window, hybrid models only their attention layers", () => {
  // As Ollama 0.40.26 describes gemma4:26b-a4b: five global layers in thirty, the rest sliding.
  const sliding = Array.from({ length: 30 }, (_, layer) => (layer + 1) % 6 !== 0);
  const gemma = kvCache({
    "gemma4.block_count": 30,
    "gemma4.attention.head_count": 16,
    "gemma4.attention.head_count_kv": sliding.map((each) => (each ? 8 : 2)),
    "gemma4.attention.key_length": 512,
    "gemma4.attention.value_length": 512,
    "gemma4.attention.key_length_swa": 256,
    "gemma4.attention.value_length_swa": 256,
    "gemma4.attention.sliding_window": 1024,
    "gemma4.attention.sliding_window_pattern": sliding,
  });
  assert.ok(at32k(gemma)! < 1, `under a GB at 32k, not tens: ${at32k(gemma)}`);
  // qwen3.8: a cache on every fourth of 65 layers.
  const qwen = kvCache({ "qwen35.block_count": 65, "qwen35.attention.head_count": 24, "qwen35.attention.head_count_kv": 4, "qwen35.attention.key_length": 256, "qwen35.attention.value_length": 256, "qwen35.full_attention_interval": 4 });
  assert.equal(qwen?.perToken, 16 * 4 * 512 * 2);
  // gpt-oss names a window but not which layers use it: every layer is counted in full, to be safe.
  const gptOss = kvCache({ "gpt-oss.block_count": 24, "gpt-oss.attention.head_count": 64, "gpt-oss.attention.head_count_kv": 8, "gpt-oss.attention.key_length": 64, "gpt-oss.attention.value_length": 64, "gpt-oss.attention.sliding_window": 128 });
  assert.deepEqual(gptOss, { perToken: 24 * 8 * 128 * 2, fixed: 0 });
  assert.equal(kvCache({ "x.attention.head_count": 8 }), null);
});

test("metadata that doesn't say what every layer holds gives no estimate, rather than a wrong one", () => {
  const base = { "x.block_count": 4, "x.attention.head_count": 8, "x.attention.head_count_kv": 4, "x.attention.key_length": 64, "x.attention.value_length": 64 };
  assert.ok(kvCache(base) !== null);
  for (const [why, change] of [
    ["no head counts", { "x.attention.head_count_kv": [], "x.attention.head_count": undefined }],
    ["a list shorter than the layers", { "x.attention.head_count_kv": [4, 4] }],
    ["a count as text", { "x.attention.head_count_kv": "4" }],
    ["a negative count", { "x.attention.head_count_kv": [4, -1, 4, 4] }],
    ["an interval of 0", { "x.full_attention_interval": 0 }],
    ["an interval past the layers", { "x.full_attention_interval": 9 }],
    ["no layer count", { "x.block_count": "4" }],
  ] as const) {
    assert.equal(kvCache({ ...base, ...change }), null, why);
  }
});
