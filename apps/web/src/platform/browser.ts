import { type ClientPlatform, readSavedEnvironments, storedExcept } from "@runnerbox/client-runtime";

const KEY = "runnerbox.environments";

const stored = (): unknown => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "[]");
  } catch {
    return [];
  }
};

// The Vite dev server's platform, chosen when no `config.json` sits beside the bundle. A plain
// browser has no main process to keep tokens in, so they sit in this origin's local storage, and
// there are no SSH routes. The desktop app replaces both, and the hosted app keeps no tokens.
export const browserPlatform: ClientPlatform = {
  catalog: {
    list: async () => readSavedEnvironments(stored()),
    save: async (environment) => localStorage.setItem(KEY, JSON.stringify([...storedExcept(stored(), environment.environmentId), environment])),
    remove: async (environmentId) => localStorage.setItem(KEY, JSON.stringify(storedExcept(stored(), environmentId))),
  },
};
