import type { RelayConfig } from "@runnerbox/contracts";

const host = (address: string) => {
  try {
    return new URL(address.startsWith("http") ? address : `https://${address}`).host;
  } catch {
    return undefined;
  }
};

// A publishable key is `pk_test_` or `pk_live_`, then base64 of its Frontend API host and a `$`.
const keyHost = (publishableKey: string) => {
  const encoded = /^pk_(?:test|live)_([A-Za-z0-9+/]+={0,2})$/.exec(publishableKey)?.[1];
  if (encoded === undefined) return undefined;
  try {
    const decoded = atob(encoded);
    return decoded.endsWith("$") ? host(decoded.slice(0, -1)) : undefined;
  } catch {
    return undefined;
  }
};

const sameAddress = (a: string, b: string) => {
  try {
    const [left, right] = [new URL(a), new URL(b)];
    return left.origin === right.origin && left.pathname.replace(/\/+$/, "") === right.pathname.replace(/\/+$/, "");
  } catch {
    return false;
  }
};

// What the hosted page signs in with, from the relay `config.json` names: nothing when the relay
// takes no sign-ins from the page, and refused when its answer doesn't agree with itself or with
// that address. These checks catch a relay that's misconfigured or not the one meant; they can't
// catch a relay that lies consistently, which the relay `config.json` names is trusted not to do.
export function webSignInSettings(config: RelayConfig, relayUrl: string) {
  const { clerkPublishableKey, webJwtTemplate } = config;
  if (clerkPublishableKey === undefined || webJwtTemplate === undefined) return "not-set-up";
  const frontendApi = host(config.clerkFrontendApi);
  if (!sameAddress(config.relayIssuer, relayUrl) || frontendApi === undefined || keyHost(clerkPublishableKey) !== frontendApi) return "mismatched";
  return { publishableKey: clerkPublishableKey, template: webJwtTemplate };
}
