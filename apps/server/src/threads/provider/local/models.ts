import { LOCAL_CONTEXT_DEFAULT, LOCAL_CONTEXT_MIN, type LocalModel } from "@runnerbox/contracts";

// The context a model runs with: what the owner set, or the default, never above what the model
// was trained with or what its server has loaded.
export const runsWith = (wanted: number, contextMax: number | null, contextLoaded: number | null) => Math.min(wanted, contextMax ?? Infinity, contextLoaded ?? Infinity);
export const contextRuns = (contextMax: number | null, contextLoaded: number | null) => runsWith(LOCAL_CONTEXT_DEFAULT, contextMax, contextLoaded);

// Why a model can't run a thread, or null: every thread reads through tools, and needs room.
export const unusable = (name: string, tools: LocalModel["tools"], contextRuns: number) =>
  tools === "no"
    ? `${name} can't call tools, and a thread reads everything through them.`
    : contextRuns < LOCAL_CONTEXT_MIN
      ? `${name} runs with ${contextRuns.toLocaleString("en-US")} tokens here, and a thread needs ${LOCAL_CONTEXT_MIN.toLocaleString("en-US")}.`
      : null;
