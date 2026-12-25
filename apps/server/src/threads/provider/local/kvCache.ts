// What a model's context cache holds in memory, from the layer and head counts Ollama's metadata
// gives, at 2 bytes a value as its default f16 cache keeps them. `perToken` grows with the
// context; `fixed` is the sliding-window layers', which keep only their window. Rough on purpose:
// it's said to the owner as "about".
export type KvCache = { readonly perToken: number; readonly fixed: number };

export function kvCache(info: Readonly<Record<string, unknown>>): KvCache | null {
  // `<architecture>.<name>`, matched by the part after the architecture.
  const raw = (name: string) => Object.entries(info).find(([key]) => key.split(".").slice(1).join(".") === name)?.[1];
  const number = (name: string) => {
    const found = raw(name);
    return typeof found === "number" ? found : null;
  };
  const layers = number("block_count");
  const headCount = number("attention.head_count");
  const width = number("embedding_length");
  if (layers === null) return null;
  // One count for every layer, or one per layer (gemma4's).
  const kvHeads = raw("attention.head_count_kv") ?? headCount;
  const headsAt = (layer: number) => (Array.isArray(kvHeads) ? (typeof kvHeads[layer] === "number" ? kvHeads[layer] : 0) : typeof kvHeads === "number" ? kvHeads : 0);
  const fallback = width !== null && headCount ? (2 * width) / headCount : null;
  const keys = number("attention.key_length");
  const values = number("attention.value_length");
  const perHead = keys !== null && values !== null ? keys + values : fallback;
  if (perHead === null) return null;
  const perHeadSliding = (number("attention.key_length_swa") ?? keys ?? 0) + (number("attention.value_length_swa") ?? values ?? 0) || perHead;
  const window = number("attention.sliding_window");
  const pattern = raw("attention.sliding_window_pattern");
  // Hybrid models (qwen35) keep a cache only on every n-th layer; the rest hold a small state.
  const interval = number("full_attention_interval");
  let perToken = 0;
  let fixed = 0;
  for (let layer = 0; layer < layers; layer += 1) {
    const heads = headsAt(layer);
    if (interval !== null && (layer + 1) % interval !== 0) continue;
    if (Array.isArray(pattern) && pattern[layer] === true && window !== null) fixed += heads * perHeadSliding * 2 * window;
    else perToken += heads * perHead * 2;
  }
  return { perToken, fixed };
}
