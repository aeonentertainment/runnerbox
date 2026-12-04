import type { ClientPlatform, SavedEnvironment } from "@runnerbox/client-runtime";

// Environments for as long as the page is open, and no server tokens at all: a Connect route buys
// a fresh session on every connect, so nothing needs one kept. Pairing by address, which would,
// is refused before its code is spent.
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
