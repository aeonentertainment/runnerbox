// What `runnerbox pair --address --app` prints: a link that opens the hosted web app's pairing form
// filled in, `<app>/pair#address=<server>&code=<code>`. Everything is in the fragment, which a
// browser never sends to the app's host. The web app's `pairingLink.ts` reads it; nothing is shared
// by import across that boundary, so a test on each side holds the same link.

// Loopback names the hosted page may reach over plain HTTP, as its CSP lists them.
const onThisMachine = (host: string) => host === "localhost" || host === "127.0.0.1";

const parsed = (flag: string, value: string) => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${flag} must be a full URL, such as https://example.com`);
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && onThisMachine(url.hostname))) {
    throw new Error(`${flag} must be https://, or http:// to 127.0.0.1 or localhost on the machine with the browser`);
  }
  if (url.username !== "" || url.password !== "") throw new Error(`${flag} can't carry a user name or password`);
  if (url.search !== "" || url.hash !== "") throw new Error(`${flag} can't have a query or a fragment`);
  return url;
};

// Checks both flags before a code is spent, and gives what builds the link from one. `address` is
// where the browser reaches this server; `app` is where the hosted web app is served, at its root
// or under a path.
export function pairingLinkFor(input: { readonly address: string | undefined; readonly app: string | undefined }) {
  const { address, app } = input;
  if (address === undefined && app === undefined) return undefined;
  if (address === undefined) throw new Error("--app needs --address: the page can't know where this server is.");
  if (app === undefined) throw new Error("--address goes into a link to the hosted web app, so it needs --app with the app's URL.");
  const server = parsed("--address", address);
  // The app pairs with a server's origin only, so a path would be dropped without a word.
  if (server.pathname !== "/") throw new Error("--address is the server's origin alone, with no path");
  const page = parsed("--app", app);
  const base = page.pathname.endsWith("/") ? page.pathname : `${page.pathname}/`;
  return (code: string) => `${page.origin}${base}pair#${new URLSearchParams({ address: server.origin, code })}`;
}
