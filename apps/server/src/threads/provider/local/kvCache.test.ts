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
