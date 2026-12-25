import type { LocalModel, LocalServerKind } from "@runnerbox/contracts";
import type { Chat } from "./chat.ts";
import { type Endpoint, GENERATION, type Limits } from "./http.ts";
import { isOllama, ollamaChat, ollamaModel, ollamaModels } from "./ollama.ts";
import { isLmStudio, openaiChat, openaiKind, openaiModel, openaiModels } from "./openai.ts";

// One place that picks a server's dialect by its kind.

// LM Studio first, as its own API is the one that says what's loaded; then Ollama's; then any
// OpenAI-compatible server.
export async function detectKind(endpoint: Endpoint, signal?: AbortSignal): Promise<LocalServerKind | null> {
  if (await isLmStudio(endpoint, signal)) return "lmstudio";
  if (await isOllama(endpoint, signal)) return "ollama";
  return openaiKind(endpoint, signal);
}

export const listModels = (endpoint: Endpoint, kind: LocalServerKind, signal?: AbortSignal): Promise<{ readonly models: ReadonlyArray<LocalModel>; readonly hidden: number }> =>
  kind === "ollama" ? ollamaModels(endpoint, signal) : openaiModels(endpoint, kind, signal);

// `thinks`: Ollama says the model reasons, so it's asked to keep that apart from its answer.
// `vision`: whether it reads images, where the server says.
export type ModelFacts = { readonly tools: LocalModel["tools"]; readonly contextMax: number | null; readonly contextLoaded: number | null; readonly thinks: boolean; readonly vision: LocalModel["tools"] };
export const modelFacts = (endpoint: Endpoint, kind: LocalServerKind, model: string, signal?: AbortSignal): Promise<ModelFacts | null> =>
  kind === "ollama" ? ollamaModel(endpoint, model, signal) : openaiModel(endpoint, kind, model, signal);

// `limits` bound each request; a review's own time limit is longer than a turn's.
export const chatFor = (endpoint: Endpoint, kind: LocalServerKind, thinks = false, limits: Limits = GENERATION): Chat => (kind === "ollama" ? ollamaChat(endpoint, thinks, limits) : openaiChat(endpoint, limits));
