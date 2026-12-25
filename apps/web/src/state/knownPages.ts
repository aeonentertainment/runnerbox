import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

// The pages in the bar each environment's last live session had, kept in this client, so an app
// opened while a machine is offline still shows where to go. Only where to go: what may be done
// comes from a live session alone. Nothing here goes to a server.
export type KnownPages = { readonly reviews: boolean; readonly chat: boolean };

export const useKnownPages = create<{
  readonly byEnvironment: Readonly<Record<string, KnownPages>>;
  readonly remember: (environmentId: string, pages: KnownPages) => void;
  readonly forget: (environmentId: string) => void;
}>()(
  persist(
    (set) => ({
      byEnvironment: {},
      remember: (environmentId, pages) => set(({ byEnvironment }) => ({ byEnvironment: { ...byEnvironment, [environmentId]: pages } })),
      forget: (environmentId) => set(({ byEnvironment }) => ({ byEnvironment: Object.fromEntries(Object.entries(byEnvironment).filter(([id]) => id !== environmentId)) })),
    }),
    { name: "runnerbox.known-pages", storage: createJSONStorage(() => localStorage) },
  ),
);
