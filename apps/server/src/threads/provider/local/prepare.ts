import { LocalModelError, type LocalAccountServer } from "@runnerbox/contracts";
import { type Lookup, resolveTarget, systemLookup } from "./address.ts";
import type { Endpoint } from "./http.ts";
import { KINDS } from "./kinds.ts";
import { runsWith } from "./models.ts";
import { type ModelFacts, modelFacts } from "./servers.ts";

// Everything a turn checks before its first request: the address under the policy, the server
// answering, the model there and able to call tools, and the context it will really run with.

export type Prepared = { readonly endpoint: Endpoint; readonly contextSize: number; readonly facts: ModelFacts };

// A server that doesn't answer on this machine is one to start; elsewhere it may be the network.
const withStart = (error: unknown, server: LocalAccountServer, endpoint: Endpoint | null) => {
  if (!(error instanceof LocalModelError)) return error;
  if (error.reason !== "unreachable" || endpoint?.target.addressClass !== "loopback") return error;
  return new LocalModelError({ reason: error.reason, detail: `${KINDS[server.kind].label} isn't running at ${server.url}. ${KINDS[server.kind].start}` });
};

export async function prepare(server: LocalAccountServer, apiKey: string | null, signal?: AbortSignal, lookup: Lookup = systemLookup): Promise<Prepared> {
  const target = await resolveTarget(server.url, server.lan, lookup);
  if (target instanceof LocalModelError) throw target;
  const endpoint = { target, apiKey };
  const facts = await modelFacts(endpoint, server.kind, server.model, signal).catch((error: unknown) => {
    throw withStart(error, server, endpoint);
  });
  const label = KINDS[server.kind].label;
  if (facts === null) {
    const fix = server.kind === "ollama" ? ` Run \`ollama pull ${server.model}\`.` : server.kind === "lmstudio" ? ` Download it in LM Studio, or run \`lms get ${server.model}\`.` : "";
    throw new LocalModelError({ reason: "model_missing", detail: `${label} at ${server.url} doesn't have ${server.model}.${fix}` });
  }
  if (facts.tools === "no") throw new LocalModelError({ reason: "no_tools", detail: `${server.model} can't call tools, and a thread reads everything through them. Pick a model that can.` });
  // LM Studio runs a model at the context it was loaded with, which Runnerbox can't set per request.
  if (server.kind === "lmstudio" && facts.contextLoaded === null) {
    throw new LocalModelError({ reason: "model_missing", detail: `${server.model} isn't loaded in LM Studio. Load it with a context of ${server.contextSize}: \`lms load ${server.model} --context-length ${server.contextSize}\`.` });
  }
  // Ollama takes the context with each request; the others run at what they loaded.
  return { endpoint, facts, contextSize: runsWith(server.contextSize, facts.contextMax, server.kind === "ollama" ? null : facts.contextLoaded) };
}
