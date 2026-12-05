import type { LinkedEnvironment } from "@runnerbox/contracts";
import type { SavedEnvironment } from "./environments.ts";

// A saved environment pinned to one key, and the relay listing a machine with the same ID that
// linked with another. One of them copied the other's ID from its public descriptor, and the client
// can't tell which, so the two are never merged and neither is re-pinned.
export const pinConflict = (saved: Pick<SavedEnvironment, "serverPublicKey"> | undefined, linked: Pick<LinkedEnvironment, "environmentPublicKey">) =>
  saved?.serverPublicKey !== undefined && linked.environmentPublicKey !== undefined && saved.serverPublicKey !== linked.environmentPublicKey;
