import type { ClientPlatform, SavedEnvironment } from "@runnerbox/client-runtime";

// Environments for as long as the page is open, and no server tokens at all: the catalog of the
// platform a refused bundle gets, which reaches nothing and keeps nothing.
export function memoryCatalog(): ClientPlatform["catalog"] {
  const saved = new Map<string, SavedEnvironment>();
  return {
    list: async () => [...saved.values()],
    save: async (environment) => {
      if (environment.token !== null) throw new Error("This page keeps no server tokens.");
      saved.set(environment.environmentId, environment);
    },
    remove: async (environmentId) => {
      saved.delete(environmentId);
    },
    canSaveTokens: async () => false,
  };
}
