import { ConnectionError } from "@runnerbox/client-runtime";
import { create } from "zustand";
import { clearPendingPairing, pendingPairing } from "../pairingLink.ts";
import { platformChoice } from "../platform.ts";
import { runtime } from "../runtime.ts";

// A pairing link that names the server which served this page pairs at once, with no form to
// press: the page is that server's own, so there's no other server the link could be steering it
// to. Already paired with it counts as paired, and the code is thrown away unspent, so it can't be
// used from the browser's history.
type ServedPairing = { readonly state: "none" | "pairing" | "paired" | "failed"; readonly error: string | null };

export const linksToItself = () => {
  const link = pendingPairing();
  return link !== null && platformChoice.servedFrom !== undefined && link.address === platformChoice.servedFrom;
};

export const useServedPairing = create<ServedPairing>(() => ({ state: linksToItself() ? "pairing" : "none", error: null }));

// Run once the saved environments are loaded, so one already paired is seen. Gives the page the
// link names to open once paired, if any.
export async function pairWithItself(): Promise<string | null> {
  const link = pendingPairing();
  if (link === null || !linksToItself()) return null;
  clearPendingPairing();
  const error = await runtime.pairDirect(link.address, link.code, "web app").then(
    () => null,
    async (cause: unknown) => {
      if (!(cause instanceof ConnectionError && cause.reason === "already_paired")) return cause instanceof Error ? cause.message : "Pairing failed.";
      await fetch(`${link.address}/api/auth/cancel-pairing`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: link.code }) }).catch(() => undefined);
      return null;
    },
  );
  const paired = error === null;
  useServedPairing.setState(paired ? { state: "paired", error: null } : { state: "failed", error });
  return paired ? (link.to ?? null) : null;
}
