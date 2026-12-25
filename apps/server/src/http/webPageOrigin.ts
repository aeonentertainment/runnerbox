import { ORIGIN_MAX_LENGTH } from "@runnerbox/contracts";

// A host name, as the URL parser writes it, for this machine alone.
export const onThisMachine = (host: string) => host === "localhost" || host.endsWith(".localhost") || host === "[::1]" || /^127(\.\d{1,3}){3}$/.test(host);

// The page a request came from, unless it's one of the few things known to be local: no `Origin`
// (the CLI), the desktop app's own `runnerbox://app`, or a page served from this machine over
// http or https (the Vite dev server, which the desktop app also loads in development). Anything
// else is a page a browser could have loaded from anywhere: another host, `null` from a sandboxed
// frame, an extension (`chrome-extension:`, `moz-extension:`, `safari-web-extension:`), `blob:` or
// `data:`. It's kept for the access list in full, as the URL parser writes it (ASCII, the host in
// punycode), or as `unknown` when it's unreadable or longer than any real origin, never cut short
// where the cut could hide the host.
export function webPageOrigin(header: string | undefined): string | undefined {
  if (header === undefined) return undefined;
  const url = URL.parse(header);
  if (url === null) return "unknown";
  const web = url.protocol === "https:" || url.protocol === "http:";
  if (url.protocol === "runnerbox:" || (web && onThisMachine(url.hostname))) return undefined;
  const shown = web ? url.origin : url.host === "" ? "unknown" : `${url.protocol}//${url.host}`;
  return shown.length > ORIGIN_MAX_LENGTH ? "unknown" : shown;
}
