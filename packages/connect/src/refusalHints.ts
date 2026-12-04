// What a person can do about a relay refusal that only waiting or trying again fixes, shown after
// its code. A Map, so a code the relay sends can't reach an object's inherited properties.
export const REFUSAL_HINTS: ReadonlyMap<string, string> = new Map([
  ["teardown_pending", "This machine's last link is still being removed from Cloudflare. Try again in a few minutes."],
  ["link_rate_limited", "This account or organization has made today's links. Try again after midnight UTC."],
  ["link_failures_limited", "Too many links failed in the last 10 minutes. Try again shortly."],
  ["provisioning_interrupted", "The link changed while the relay was setting up its tunnel. Link again."],
]);
