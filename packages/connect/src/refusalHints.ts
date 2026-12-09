// What a person can do about a relay refusal, shown after its code. A hint reads the code alone,
// never the refusal's body. A Map, so a code the relay sends can't reach an object's inherited
// properties.
export const REFUSAL_HINTS: ReadonlyMap<string, string> = new Map([
  ["teardown_pending", "This machine's last link is still being removed from Cloudflare. Try again in a few minutes."],
  ["link_rate_limited", "This account or organization has made today's links. Try again after midnight UTC."],
  ["link_failures_limited", "Too many links failed in the last 10 minutes. Try again shortly."],
  ["provisioning_interrupted", "The link changed while the relay was setting up its tunnel. Link again."],
  ["link_limit_reached", "This account or organization holds as many machines as its cap allows. Unlink one to link another."],
  ["free_link_ceiling_reached", "The relay holds as many links as its operator allows in all. Unlinking won't help: its operator has to raise the limit, or a paid plan, where the relay offers one, links past it."],
]);
