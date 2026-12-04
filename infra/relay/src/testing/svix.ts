// Signs a webhook body the way Svix does for Clerk, for tests: a `v1` HMAC-SHA256 over
// `<id>.<timestamp>.<body>` under the `whsec_` secret's bytes.

export const WEBHOOK_SECRET = `whsec_${btoa("webhook-signing-secret")}`;
const secretBytes = Uint8Array.from(atob(WEBHOOK_SECRET.slice("whsec_".length)), (character) => character.charCodeAt(0));

export async function svixHeaders(body: string, options: { id?: string; at?: number; secret?: Uint8Array<ArrayBuffer> } = {}) {
  const id = options.id ?? `msg_${crypto.randomUUID()}`;
  const timestamp = String(options.at ?? Math.floor(Date.now() / 1000));
  const key = await crypto.subtle.importKey("raw", options.secret ?? secretBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const tag = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${id}.${timestamp}.${body}`)));
  return { "svix-id": id, "svix-timestamp": timestamp, "svix-signature": `v1,${btoa(String.fromCharCode(...tag))}` };
}
