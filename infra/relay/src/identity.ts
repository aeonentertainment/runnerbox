import { UserId } from "@runnerbox/contracts";
import * as Schema from "effect/Schema";
import { createRemoteJWKSet, jwtVerify } from "jose";

// Who a Clerk token belongs to, and how they signed in. Only Clerk-signed JWTs from this relay's
// Clerk instance count, of two kinds:
// - `oauth`: an access token whose `client_id` is one of the relay's own OAuth clients, the CLI
//   and the desktop app. A token Clerk issued to any other app on the same instance is refused. Clerk's
//   opaque OAuth tokens can't be tied to a client without a secret, which public clients don't
//   have, so those are refused too; the OAuth apps must issue JWT access tokens.
// - `browser`: a session token from the hosted web app, made from a JWT template whose `aud` is
//   this relay and whose `azp`, which Clerk sets to the page's origin, is one the operator
//   listed. An ordinary session token has no `aud`, so the same page can't use one, and a page
//   on another origin gets a different `azp`. It must last at most 5 minutes and come from an
//   active session. The relay takes these on fewer routes.
// Returns null for anything else.
export const MAX_BROWSER_TOKEN_SECONDS = 5 * 60;
const isUserId = Schema.is(UserId);

export type Identity ={ userId: string; via: "oauth" | "browser" };

export interface IdentityVerifier {
  verify(token: string): Promise<Identity | null>;
}

export function clerkIdentity(config: {
  frontendApi: string;
  clientIds: ReadonlyArray<string>;
  // Absent unless the operator runs the hosted web app; browser tokens are then refused.
  browser?: { audience: string; origins: ReadonlyArray<string> } | undefined;
}): IdentityVerifier {
  const base = config.frontendApi.startsWith("http") ? config.frontendApi.replace(/\/+$/, "") : `https://${config.frontendApi}`;
  const jwks = createRemoteJWKSet(new URL(`${base}/.well-known/jwks.json`));
  const clients = new Set(config.clientIds);
  const origins = new Set(config.browser?.origins);
  return {
    async verify(token) {
      try {
        const { payload } = await jwtVerify(token, jwks, { issuer: base, algorithms: ["RS256"] });
        // Clerk's user ID shape, so a subject can never be read as an organization's ID.
        if (!isUserId(payload.sub)) return null;
        // Clerk's OAuth access tokens always name their client in `client_id`. `azp` is never
        // read here: on a session token it's whatever `Origin` the minting request sent.
        if (typeof payload.client_id === "string") return clients.has(payload.client_id) ? { userId: payload.sub, via: "oauth" } : null;
        const browser = config.browser;
        if (!browser || typeof payload.azp !== "string" || !origins.has(payload.azp) || payload.aud !== browser.audience) return null;
        // A template can be made to last for years; a page asks for a fresh one every minute.
        if (typeof payload.iat !== "number" || typeof payload.exp !== "number" || payload.exp - payload.iat > MAX_BROWSER_TOKEN_SECONDS) return null;
        // Clerk names the session's status in `sts`; a signed-out or ended session's token is refused.
        if (payload.sts !== undefined && payload.sts !== "active") return null;
        return { userId: payload.sub, via: "browser" };
      } catch {
        return null;
      }
    },
  };
}
