import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

// The methods each environment's server last answered, kept in this client, so an app opened while
// a machine is offline still shows the pages that machine can serve. Null is a server older than
// being asked. Nothing here goes to a server.
export const useKnownMethods = create<{
  readonly byEnvironment: Readonly<Record<string, ReadonlyArray<string> | null>>;
  readonly remember: (environmentId: string, methods: ReadonlyArray<string> | null) => void;
}>()(
  persist(
    (set) => ({
      byEnvironment: {},
      remember: (environmentId, methods) => set(({ byEnvironment }) => ({ byEnvironment: { ...byEnvironment, [environmentId]: methods } })),
    }),
    { name: "runnerbox.known-methods", storage: createJSONStorage(() => localStorage) },
  ),
);
