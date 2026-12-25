import type { LocalServerKind } from "@runnerbox/contracts";

// Each kind of model server: its name, the port it listens on by default, how to start it in
// words, and the command alone, to copy.
export const KINDS = {
  ollama: { label: "Ollama", port: 11434, start: "Start Ollama: open the Ollama app, or run `ollama serve`.", command: "ollama serve" },
  lmstudio: { label: "LM Studio", port: 1234, start: "Start LM Studio's server: Developer, Start server, or run `lms server start`.", command: "lms server start" },
  llamacpp: { label: "llama.cpp", port: 8080, start: "Start llama.cpp's server: `llama-server -m <model>.gguf --jinja -c 32768`.", command: "llama-server -m <model>.gguf --jinja -c 32768" },
  vllm: { label: "vLLM", port: 8000, start: "Start vLLM: `vllm serve <model> --enable-auto-tool-choice --tool-call-parser <parser>`.", command: "vllm serve <model> --enable-auto-tool-choice --tool-call-parser <parser>" },
  openai: { label: "OpenAI-compatible server", port: null, start: "Start the model server.", command: null },
} as const satisfies Record<LocalServerKind, { readonly label: string; readonly port: number | null; readonly start: string; readonly command: string | null }>;
