import { create } from "zustand";

// How the first-run page paired, for its last screen to say.
export type PairedBy = "ssh" | "address" | "this-machine";

// What keeps the app on the first-run page once it has a machine: a pairing under way, whose save
// would otherwise take the app past the page before it says the pairing worked, and then the
// machine it paired, until the person opens it. Kept outside the page, which the app shell decides
// whether to show.
export const useFirstRunPaired = create<{
  pairing: boolean;
  paired: { readonly environmentId: string; readonly by: PairedBy } | null;
  hold: (pairing: boolean) => void;
  show: (environmentId: string, by: PairedBy) => void;
  done: () => void;
}>()((set) => ({
  pairing: false,
  paired: null,
  hold: (pairing) => set({ pairing }),
  show: (environmentId, by) => set({ pairing: false, paired: { environmentId, by } }),
  done: () => set({ pairing: false, paired: null }),
}));
