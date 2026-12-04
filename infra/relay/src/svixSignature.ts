// Checks Svix's `v1` signature, which Clerk's webhooks carry: HMAC-SHA256 over
// `<svix-id>.<svix-timestamp>.<body>` under the endpoint's `whsec_` secret, with a timestamp at most
// 5 minutes off, Svix's own tolerance. Returns the message ID, which the caller spends once, or null.
// Written after T3 Code's relay (see docs/t3code-map.json), on Web Crypto.

export const SVIX_TOLERANCE_SECONDS = 5 * 60;

const bytesOf = (base64: string) => {
  try {
    return Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
  } catch {
    return null;
  }
};

export async function verifySvix(input: { secret: string; headers: Headers; body: string; nowSeconds: number }) {
  const id = input.headers.get("svix-id");
  const timestamp = input.headers.get("svix-timestamp") ?? "";
  const signatures = input.headers.get("svix-signature");
  if (!id || !signatures || !/^\d+$/.test(timestamp) || Math.abs(input.nowSeconds - Number(timestamp)) > SVIX_TOLERANCE_SECONDS) return null;
  const secret = bytesOf(input.secret.replace(/^whsec_/, ""));
  if (!secret || secret.length === 0) return null;
  const key = await crypto.subtle.importKey("raw", secret, { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const signed = new TextEncoder().encode(`${id}.${timestamp}.${input.body}`);
  // Space-separated `<version>,<base64 tag>` entries, one per active secret while one is rolled.
  for (const entry of signatures.split(" ")) {
    const [version, encoded] = entry.split(",");
    const tag = version === "v1" && encoded ? bytesOf(encoded) : null;
    if (tag && (await crypto.subtle.verify("HMAC", key, tag, signed))) return id;
  }
  return null;
}
