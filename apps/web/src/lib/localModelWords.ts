import type { LocalModel, LocalTestResult } from "@runnerbox/contracts";

// Thousands of tokens as people say them: 32,768 is "32k".
export const kiloTokens = (count: number) => `${Math.floor(count / 1000)}k`;
// A model's weights in GB as the servers list them, 1000-based; a machine's memory as it's sold, 1024-based.
const weightGb = (bytes: number) => `${(bytes / 1e9).toFixed(1)} GB`;
const memoryGb = (bytes: number) => `${Math.round(bytes / 2 ** 30)} GB`;

// What a model needs in memory, roughly: its weights and the context it runs with. Where the server
// doesn't say what a token of context holds, a fifth of the weights stands in for it.
export const memoryNeeded = (model: LocalModel, contextSize: number) =>
  model.sizeBytes === null ? null : model.sizeBytes + (model.kvBytesPerToken === undefined ? model.sizeBytes * 0.2 : model.kvBytesPerToken * contextSize + (model.kvFixedBytes ?? 0));
// The machine a server runs on, as the server reports it: its memory, what CI holds of it (its VMs
// and the memory kept free for jobs), and the environment's name, so a laptop managing another
// machine never reads "this machine" as itself.
export type Machine = { readonly name: string; readonly memory: number; readonly ci: number };

// A model that needs more than three quarters of what CI leaves leaves too little for the rest.
const FITS = 0.75;
const room = (machine: Machine) => Math.max(0, machine.memory - machine.ci);
export const fits = (model: LocalModel, contextSize: number, machine: Machine | null) => {
  const needed = memoryNeeded(model, contextSize);
  return machine === null || needed === null ? null : needed <= room(machine) * FITS;
};

// Whether it will run there, when the server is on the environment's own machine; nothing for one
// elsewhere. Rough, so said as a likelihood: too high for models whose cache has a short window.
export function fitWords(model: LocalModel, contextSize: number, machine: Machine | null) {
  const needed = memoryNeeded(model, contextSize);
  if (machine === null || needed === null) return null;
  const beside = machine.ci > 0 ? ` beside ${memoryGb(machine.ci)} for CI` : "";
  return fits(model, contextSize, machine) ? `fits in ${machine.name}'s ${memoryGb(machine.memory)}${beside}` : `needs about ${memoryGb(needed)}, ${machine.name} has ${memoryGb(room(machine))}${machine.ci > 0 ? " CI leaves free" : ""}: it may be slow or fail`;
}

// One model's line under its name, at the context it would run with. Tools aren't mentioned when
// it has them: that's every model that can be picked.
export function modelFacts(model: LocalModel, machine: Machine | null, contextSize = model.contextRuns) {
  const context = model.contextMax !== null && model.contextMax > contextSize ? `${kiloTokens(contextSize)} context, up to ${kiloTokens(model.contextMax)}` : `${kiloTokens(contextSize)} context`;
  const fit = fitWords(model, contextSize, machine);
  return [model.sizeBytes === null ? null : weightGb(model.sizeBytes), model.parameters, context, fit, model.tools === "unknown" ? "Test to check it can use tools" : null].filter((part) => part !== null).join(" · ");
}

// The one to start on: of the models that can work here, the largest that fits beside CI, else the
// smallest, so a first try neither crawls, fails to load, nor takes CI's memory.
export function bestModel(models: ReadonlyArray<LocalModel>, machine: Machine | null) {
  const usable = models.filter((model) => model.unusable === null);
  const known = usable.filter((model) => model.tools === "yes");
  const pool = known.length > 0 ? known : usable;
  const bySize = [...pool].sort((a, b) => (b.sizeBytes ?? 0) - (a.sizeBytes ?? 0));
  return bySize.find((model) => fits(model, model.contextRuns, machine) !== false) ?? bySize.at(-1) ?? null;
}

// What a test means for the owner. Under 10 tokens a second, a long answer takes minutes.
export function testWords(result: LocalTestResult) {
  if (!result.calledTool) return { works: false, text: "It answered without using its tool, so threads won't work on it." };
  const speed = `First word in ${(result.firstTokenMs / 1000).toFixed(1)} s${result.tokensPerSecond === null ? "" : `, ${result.tokensPerSecond} tokens a second`}.`;
  return result.tokensPerSecond !== null && result.tokensPerSecond < 10 ? { works: true, text: `Works, but an answer may take minutes. ${speed}` } : { works: true, text: `Works. ${speed}` };
}

// Whether an address names this machine, so evidence never crosses the network to it. The server
// decides by the address it resolves; this only says when to ask the owner first.
export function isLoopback(url: string) {
  if (!URL.canParse(url)) return true;
  const host = new URL(url).hostname;
  return host === "localhost" || host === "[::1]" || /^127\./.test(host);
}
