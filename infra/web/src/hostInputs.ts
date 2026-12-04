// What an operator names when preparing the hosted web app. Each value goes into the page's CSP, so
// anything but a plain origin or hostname is refused rather than escaped.
export type HostInputs = {
  // The relay's origin, as `RELAY_ISSUER` names it: `https://relay.example.com`.
  readonly relayUrl: string;
  // The Clerk instance's Frontend API host, as the relay's `CLERK_FRONTEND_API`: `clerk.example.com`.
  readonly clerkFrontendApi: string;
  // The relay's `TUNNEL_BASE_DOMAIN`. Each linked machine is reached at `rbx-<hex>.<this>`.
  readonly tunnelDomain: string;
};

// Lowercase labels, ending in a letters-only or punycode (`xn--`) top-level domain. It can't tell
// a public suffix such as `co.uk` from a domain you own; docs/web-setup.md says to check.
const HOSTNAME = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+([a-z]{2,63}|xn--[a-z0-9-]{1,59})$/;

export function readHostInputs(raw: { readonly relayUrl: string; readonly clerkFrontendApi: string; readonly tunnelDomain: string }): HostInputs {
  const relay = URL.canParse(raw.relayUrl) ? new URL(raw.relayUrl) : null;
  if (relay === null || relay.protocol !== "https:" || relay.username !== "" || relay.password !== "" || relay.port !== "" || relay.pathname !== "/" || relay.search !== "" || relay.hash !== "" || !HOSTNAME.test(relay.hostname)) {
    throw new Error(`The relay URL "${raw.relayUrl}" isn't an https origin, such as https://relay.example.com.`);
  }
  for (const [name, host] of [["Clerk Frontend API host", raw.clerkFrontendApi], ["tunnel domain", raw.tunnelDomain]] as const) {
    if (!HOSTNAME.test(host)) throw new Error(`The ${name} "${host}" isn't a lowercase hostname, such as example.net.`);
  }
  return { relayUrl: relay.origin, clerkFrontendApi: raw.clerkFrontendApi, tunnelDomain: raw.tunnelDomain };
}
