// The pairing link this load opened with, if any (its shape is in `@runnerbox/contracts`).
// `main.tsx` imports this first, so the link leaves the address bar, and its entry in this tab's
// history is replaced, before any other module runs; nothing here logs it. The link only fills in
// the pairing form; the person still presses Pair.

import { type PairingLink, readPairingLink } from "@runnerbox/contracts";

const base = import.meta.env?.BASE_URL ?? "/";
let pending: PairingLink | null = null;
if (typeof window !== "undefined" && window.location.pathname === `${base}pair`) {
  pending = readPairingLink(window.location.href, base);
  // Gone from the address bar and this tab's history entry, whether or not it read as a link. The
  // browser's global history may still have recorded it; the code is single-use and lasts 15 minutes.
  window.history.replaceState(null, "", base);
}
let dialogShown = false;

// The link this load opened with, until a pairing from it succeeds.
export const pendingPairing = () => pending;
export const clearPendingPairing = () => {
  pending = null;
};

// Whether the pairing dialog should open by itself: once per link, not again after it's closed.
export const pairingLinkOpensDialog = () => pending !== null && !dialogShown;
export const pairingLinkDialogClosed = () => {
  dialogShown = true;
};
