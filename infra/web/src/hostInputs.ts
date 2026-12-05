// What an operator names when preparing the hosted web app: the relay it signs in to, or nothing,
// for an app that only pairs by address. The relay goes into `config.json`, and its presence
// decides whether the CSP lets Clerk's sign-in in, so anything but a plain origin is refused.
export type HostInputs = {
  // The relay's origin, as `RELAY_ISSUER` names it: `https://relay.example.com`.
  readonly relayUrl?: string;
};

// Lowercase labels, ending in a letters-only or punycode (`xn--`) top-level domain.
const HOSTNAME = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+([a-z]{2,63}|xn--[a-z0-9-]{1,59})$/;

export function readHostInputs(raw: { readonly relayUrl: string | undefined }): HostInputs {
  if (raw.relayUrl === undefined) return {};
  const relay = URL.canParse(raw.relayUrl) ? new URL(raw.relayUrl) : null;
  if (relay === null || relay.protocol !== "https:" || relay.username !== "" || relay.password !== "" || relay.port !== "" || relay.pathname !== "/" || relay.search !== "" || relay.hash !== "" || !HOSTNAME.test(relay.hostname)) {
    throw new Error(`The relay URL "${raw.relayUrl}" isn't an https origin, such as https://relay.example.com.`);
  }
  return { relayUrl: relay.origin };
}
