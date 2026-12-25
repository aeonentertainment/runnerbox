import { ConnectionError } from "@runnerbox/client-runtime";
import { create } from "zustand";
import { clearPendingPairing, pendingPairing } from "../pairingLink.ts";
import { platformChoice } from "../platform.ts";
import { runtime } from "../runtime.ts";

// A pairing link that names the server which served this page pairs at once, with no form to
// press: the page is that server's own, so there's no other server the link could be steering it
// to. Already paired with it counts as paired, and leaves the code unspent.
type ServedPairing = { readonly state: "none" | "pairing" | "paired" | "failed"; readonly error: string | null };

export const linksToItself = () => {
  const link = pendingPairing();
  return link !== null && platformChoice.servedFrom !== undefined && link.address === platformChoice.servedFrom;
};

export const useServedPairing = create<ServedPairing>(() => ({ state: linksToItself() ? "pairing" : "none", error: null }));

// Run once the saved environments are loaded, so one already paired is seen.
export async function pairWithItself() {
  const link = pendingPairing();
  if (link === null || !linksToItself()) return;
  clearPendingPairing();
  await runtime.pairDirect(link.address, link.code, "web app").then(
    () => useServedPairing.setState({ state: "paired", error: null }),
    (cause: unknown) =>
      useServedPairing.setState(
        cause instanceof ConnectionError && cause.reason === "already_paired" ? { state: "paired", error: null } : { state: "failed", error: cause instanceof Error ? cause.message : "Pairing failed." },
      ),
  );
}
