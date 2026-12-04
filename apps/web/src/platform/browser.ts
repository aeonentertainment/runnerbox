import { type ClientPlatform, readSavedEnvironments } from "@runnerbox/client-runtime";

const KEY = "runnerbox.environments";

// The Vite dev server's platform, chosen when no `config.json` sits beside the bundle. A plain
// browser has no main process to keep tokens in, so they sit in this origin's local storage, and
// there are no SSH routes. The desktop app replaces both, and the hosted app keeps no tokens.
export const browserPlatform: ClientPlatform = {
  catalog: {
    list: async () => {
      try {
        return readSavedEnvironments(JSON.parse(localStorage.getItem(KEY) ?? "[]"));
      } catch {
        return [];
      }
    },
    save: async (environment) => {
      const saved = (await browserPlatform.catalog.list()).filter((other) => other.environmentId !== environment.environmentId);
      localStorage.setItem(KEY, JSON.stringify([...saved, environment]));
    },
    remove: async (environmentId) => {
      const saved = (await browserPlatform.catalog.list()).filter((other) => other.environmentId !== environmentId);
      localStorage.setItem(KEY, JSON.stringify(saved));
    },
  },
};
