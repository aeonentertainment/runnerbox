// A pairing link, as `runnerbox pair --address … --app …` prints it: `<app>/pair#address=<server>&code=<code>`.
// Everything is in the fragment, which a browser never sends to the host, so the hosted origin
// never sees the code. `main.tsx` imports this first, so the link is out of the address bar and
// history before any other module runs, and nothing here logs it. The link only fills in the
// pairing form; the person still presses Pair.

export type PairingLink = { readonly address: string; readonly code: string };

const onThisMachine = (host: string) => host === "localhost" || host === "127.0.0.1" || host === "[::1]";

// The link's address and code, when it's one: an HTTPS server, or plain HTTP on this machine, and
// a code of the characters `runnerbox pair` prints. Anything else is no link.
export function readPairingLink(href: string, base: string): PairingLink | null {
  const url = URL.parse(href);
  if (url === null || url.pathname !== `${base}pair`) return null;
  const fields = new URLSearchParams(url.hash.slice(1));
  const server = URL.parse(fields.get("address") ?? "");
  const code = (fields.get("code") ?? "").trim();
  if (server === null || server.username !== "" || server.password !== "") return null;
  if (server.protocol !== "https:" && !(server.protocol === "http:" && onThisMachine(server.hostname))) return null;
  if (!/^[A-Za-z0-9-]{4,64}$/.test(code)) return null;
  return { address: server.origin, code };
}

const base = import.meta.env?.BASE_URL ?? "/";
let pending: PairingLink | null = null;
if (typeof window !== "undefined" && window.location.pathname === `${base}pair`) {
  pending = readPairingLink(window.location.href, base);
  // Gone from the address bar and from history, whether or not it read as a link.
  window.history.replaceState(null, "", base);
}

// The link this load opened with, until a pairing from it succeeds.
export const pendingPairing = () => pending;
export const clearPendingPairing = () => {
  pending = null;
};
