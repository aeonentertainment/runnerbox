// The web page a request came from, when its `Origin` names one a browser could have loaded from
// anywhere: http or https on a host other than this machine, or the opaque `null` that a sandboxed
// frame on any site sends. Undefined for no `Origin` (the CLI), a page served from this machine
// (the Vite dev server), and an app's own scheme, such as the desktop app's `runnerbox://app`,
// which no web page can send. Cleaned for the access list: scheme, host and port as the URL parser
// writes them (ASCII, the host in punycode), at most 200 characters, or `unknown` for `null`.
export function webPageOrigin(header: string | undefined): string | undefined {
  if (header === undefined) return undefined;
  const url = URL.parse(header);
  if (url === null) return "unknown";
  if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
  const host = url.hostname;
  const onThisMachine = host === "localhost" || host.endsWith(".localhost") || host === "[::1]" || /^127(\.\d{1,3}){3}$/.test(host);
  return onThisMachine ? undefined : url.origin.slice(0, 200);
}
