import { useComposerDraftStore } from "../composerDraftStore.ts";
import { appAtomRegistry } from "../rpc/atomRegistry.ts";
import { usePreferences } from "./preferences.ts";
import { useServerUpdates } from "./serverUpdates.ts";
import { useUpdateEverything } from "./updateEverything.ts";

// Everything the app's own stores hold about machines: which one is shown, unsent drafts (kept in
// local storage), update runs, and every answer the atoms cached. Emptied on the hosted app's
// sign-out. Theme, notification and model choices aren't about a machine and stay.
export function clearEnvironmentData() {
  usePreferences.getState().setActive(null);
  useComposerDraftStore.setState({ drafts: {}, waiting: {} });
  useServerUpdates.setState({ runs: {} });
  useUpdateEverything.setState({ run: null });
  appAtomRegistry.reset();
}
