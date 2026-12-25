// What a model's context cache holds in memory, from the layer and head counts Ollama's metadata
// gives, at 2 bytes a value as its default f16 cache keeps them. `perToken` grows with the
// context; `fixed` is the sliding-window layers', which keep only their window. Rough on purpose:
// it's said to the owner as "about". Null unless the metadata says what every layer holds, since
// a guess there was wrong often enough to mislead.
export type KvCache = { readonly perToken: number; readonly fixed: number };

const count = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value > 0;

export function kvCache(info: Readonly<Record<string, unknown>>): KvCache | null {
  // `<architecture>.<name>`, matched by the part after the architecture.
  const raw = (name: string) => Object.entries(info).find(([key]) => key.split(".").slice(1).join(".") === name)?.[1];
  const layers = raw("block_count");
  if (!count(layers)) return null;
  // One count for every layer, or one per layer (gemma4's), each a positive whole number.
  const kvHeads = raw("attention.head_count_kv") ?? raw("attention.head_count");
  const heads = Array.isArray(kvHeads) ? kvHeads.slice(0, layers) : Array.from({ length: layers }, () => kvHeads);
  if (heads.length < layers || !heads.every(count)) return null;
  const width = raw("embedding_length");
  const headCount = raw("attention.head_count");
  const keys = raw("attention.key_length");
  const values = raw("attention.value_length");
  const perHead = count(keys) && count(values) ? keys + values : count(width) && count(headCount) ? (2 * width) / headCount : null;
  if (perHead === null) return null;
  const keysSliding = raw("attention.key_length_swa");
  const valuesSliding = raw("attention.value_length_swa");
  const perHeadSliding = count(keysSliding) && count(valuesSliding) ? keysSliding + valuesSliding : perHead;
  // Sliding layers need both their window and which layers they are; without both, every layer counts in full.
  const window = raw("attention.sliding_window");
  const pattern = raw("attention.sliding_window_pattern");
  const sliding = count(window) && Array.isArray(pattern) && pattern.length >= layers && pattern.slice(0, layers).every((each) => typeof each === "boolean") ? pattern : null;
  // Hybrid models (qwen35) keep a cache only on every n-th layer; the rest hold a small state.
  const interval = raw("full_attention_interval");
  if (interval !== undefined && !(count(interval) && interval <= layers)) return null;
  let perToken = 0;
  let fixed = 0;
  for (let layer = 0; layer < layers; layer += 1) {
    if (count(interval) && (layer + 1) % interval !== 0) continue;
    const layerHeads = heads[layer]!;
    if (sliding !== null && sliding[layer] === true && count(window)) fixed += layerHeads * perHeadSliding * 2 * window;
    else perToken += layerHeads * perHead * 2;
  }
  return { perToken, fixed };
}
