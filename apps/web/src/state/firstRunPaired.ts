import { create } from "zustand";

// How the first-run page paired, for its last screen to say.
export type PairedBy = "ssh" | "address" | "this-machine";

// The environment the first-run page just paired, which it keeps showing, to say what the pairing
// allows, until the person opens it. Kept outside the page because saving the environment is what
// would otherwise take the app past it.
export const useFirstRunPaired = create<{
  paired: { readonly environmentId: string; readonly by: PairedBy } | null;
  show: (environmentId: string, by: PairedBy) => void;
  done: () => void;
}>()((set) => ({
  paired: null,
  show: (environmentId, by) => set({ paired: { environmentId, by } }),
  done: () => set({ paired: null }),
}));
