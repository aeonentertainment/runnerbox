import type { ConnectionState } from "@runnerbox/client-runtime";
import type { KnownPages } from "../state/knownPages.ts";
import { PAIRING_ENDED } from "./pairingEnded.ts";
import { type Capabilities, capabilitiesOf, NO_CAPABILITIES } from "./serverCapabilities.ts";

// What an environment offers for its connection: everything its server answers and its live
// session may do; while it isn't connected, only the pages its last live session had, `known`;
// and nothing once its pairing has ended. `pages` is what to remember from a live session.
export function offlineCapabilities(connection: ConnectionState | undefined, methods: ReadonlyArray<string> | null | undefined, known: KnownPages | undefined): { readonly capabilities: Capabilities; readonly pages: KnownPages | null | "forget" } {
  if (connection?.status === "disconnected" && PAIRING_ENDED.has(connection.reason)) return { capabilities: NO_CAPABILITIES, pages: "forget" };
  if (connection?.status === "connected" && methods !== undefined) {
    const live = capabilitiesOf(methods, connection.scopes);
    return { capabilities: live, pages: { reviews: live.reviews, chat: live.chat } };
  }
  return { capabilities: { ...NO_CAPABILITIES, ...known }, pages: null };
}
