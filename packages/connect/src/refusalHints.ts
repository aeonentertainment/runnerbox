// What a person can do about a relay refusal that only waiting fixes, shown after its code.
export const REFUSAL_HINTS: Partial<Record<string, string>> = {
  teardown_pending: "This machine's last link is still being removed from Cloudflare. Try again in a few minutes.",
  link_rate_limited: "This account or organization has made today's links. Try again after midnight UTC.",
  link_failures_limited: "Too many links failed in the last 10 minutes. Try again shortly.",
};
