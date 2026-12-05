// A pairing link: `<app>/pair#address=<server>&code=<code>`, as `runnerbox pair --address <server>
// --app <app>` prints it, built on the server's side. Everything is in the fragment, which a
// browser never sends to the host, so the hosted origin never sees the code. `main.tsx` imports this
// first, so the link leaves the address bar, and its entry in this tab's history is replaced, before
// any other module runs; nothing here logs it. The link only fills in the pairing form; the person
// still presses Pair.

import { parseUrl } from "./lib/parseUrl.ts";

export type PairingLink = { readonly address: string; readonly code: string };

// The loopback names the hosted page's CSP lets it reach over plain HTTP.
const onThisMachine = (host: string) => host === "localhost" || host === "127.0.0.1";

// The origin of a server the hosted app may pair with: HTTPS, or plain HTTP on this machine, with
// no credentials in it. Null for anything else, typed or from a link.
export function pairableAddress(address: string): string | null {
  const server = parseUrl(address.trim());
  if (server === undefined || server.username !== "" || server.password !== "") return null;
  if (server.protocol !== "https:" && !(server.protocol === "http:" && onThisMachine(server.hostname))) return null;
  return server.origin;
}

// The link's address and code, when it's one: a pairable address, and a code of the characters
// `runnerbox pair` prints. Anything else is no link.
export function readPairingLink(href: string, base: string): PairingLink | null {
  const url = parseUrl(href);
  if (url === undefined || url.pathname !== `${base}pair`) return null;
  const fields = new URLSearchParams(url.hash.slice(1));
  const address = pairableAddress(fields.get("address") ?? "");
  const code = (fields.get("code") ?? "").trim();
  if (address === null || !/^[A-Za-z0-9-]{4,64}$/.test(code)) return null;
  return { address, code };
}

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
