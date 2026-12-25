// A pairing link: `<app>/pair#address=<server>&code=<code>`, which `runnerbox pair --address
// --app` prints and the hosted web app reads to fill in its pairing form. Everything is in the
// fragment, which a browser never sends to the app's host. Both sides use these, so the link's
// shape and the address rule can't drift apart. The page runs this, so no `URL.parse` or
// `URL.canParse`, which Safari 16 lacks.

// `to` is a page of the app to open once paired, such as `/runs?repo=owner%2Fname`, which only a page
// that the server named by `address` served itself follows.
export type PairingLink = { readonly address: string; readonly code: string; readonly to?: string };

// Why a URL isn't one the hosted app may pair with, or be, for the side that explains it.
export type OriginProblem = "not_a_url" | "not_https" | "credentials" | "not_an_origin";

const parsed = (value: string) => {
  try {
    return new URL(value);
  } catch {
    return undefined;
  }
};

// Loopback names the hosted page may reach over plain HTTP, as its CSP lists them.
const onThisMachine = (host: string) => host === "localhost" || host === "127.0.0.1";

// A server the hosted app pairs with, and the app itself, are each an origin alone: HTTPS, or plain
// HTTP to 127.0.0.1 or localhost, with no credentials, path, query or fragment.
export function checkOrigin(value: string): { readonly origin: string } | { readonly problem: OriginProblem } {
  const url = parsed(value.trim());
  if (url === undefined) return { problem: "not_a_url" };
  if (url.protocol !== "https:" && !(url.protocol === "http:" && onThisMachine(url.hostname))) return { problem: "not_https" };
  if (url.username !== "" || url.password !== "") return { problem: "credentials" };
  if (url.pathname !== "/" || url.search !== "" || url.hash !== "") return { problem: "not_an_origin" };
  return { origin: url.origin };
}

// The origin of a server the hosted app may pair with, or null.
export function pairableAddress(address: string): string | null {
  const checked = checkOrigin(address);
  return "origin" in checked ? checked.origin : null;
}

// The characters `runnerbox pair` prints a code in.
const CODE = /^[A-Za-z0-9-]{4,64}$/;

// The link to the app at `app` (an origin) that pairs with the server at `address` (an origin).
export const pairingLink = (app: string, link: PairingLink) => `${app}/pair#${new URLSearchParams({ address: link.address, code: link.code, ...(link.to === undefined ? {} : { to: link.to }) })}`;

// A path and query on the app's own origin: one leading slash, no backslash, nothing that could
// name another host.
const APP_PAGE = /^\/(?![/\\])[\w\-/]*(?:\?[\w\-=&%.]*)?$/;

// The link's address and code, when `href` is one under the app's `base` path: a pairable address
// and a code of the characters `runnerbox pair` prints. Anything else is no link.
export function readPairingLink(href: string, base: string): PairingLink | null {
  const url = parsed(href);
  if (url === undefined || url.pathname !== `${base}pair`) return null;
  const fields = new URLSearchParams(url.hash.slice(1));
  const address = pairableAddress(fields.get("address") ?? "");
  const code = (fields.get("code") ?? "").trim();
  if (address === null || !CODE.test(code)) return null;
  const to = fields.get("to");
  return to !== null && APP_PAGE.test(to) && to.length <= 200 ? { address, code, to } : { address, code };
}
