import { LOCAL_CONTEXT_DEFAULT, type LocalModel } from "@runnerbox/contracts";

// The context a model runs with: what the owner set, or the default, never above what the model
// was trained with or what its server has loaded.
export const runsWith = (wanted: number, contextMax: number | null, contextLoaded: number | null) => Math.min(wanted, contextMax ?? Infinity, contextLoaded ?? Infinity);
export const contextRuns = (contextMax: number | null, contextLoaded: number | null) => runsWith(LOCAL_CONTEXT_DEFAULT, contextMax, contextLoaded);

// Every thread reads through tools, so a model that can't call them can't run one.
export const toolsUnusable = (name: string, tools: LocalModel["tools"]) => (tools === "no" ? `${name} can't call tools, and a thread reads everything through them.` : null);
