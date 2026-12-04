import { createRemoteJWKSet, jwtVerify } from "jose";

// Who a Clerk token belongs to, and how they signed in. Only Clerk-signed JWTs from this relay's
// Clerk instance count, of two kinds:
// - `oauth`: an access token issued to one of the relay's own OAuth clients, the CLI and the
//   desktop app. A token Clerk issued to any other app on the same instance is refused. Clerk's
//   opaque OAuth tokens can't be tied to a client without a secret, which public clients don't
//   have, so those are refused too; the OAuth apps must issue JWT access tokens.
// - `browser`: a session token from the hosted web app, made from a JWT template whose `aud` is
//   this relay and whose `azp`, which Clerk sets to the page's origin, is one the operator
//   listed. An ordinary session token has no `aud`, so the same page can't use one, and a page
//   on another origin gets a different `azp`. The relay takes these on fewer routes.
// Returns null for anything else.
export type Identity = { userId: string; via: "oauth" | "browser" };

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
        if (typeof payload.sub !== "string" || !payload.sub) return null;
        const client = typeof payload.client_id === "string" ? payload.client_id : payload.azp;
        if (typeof client === "string" && clients.has(client)) return { userId: payload.sub, via: "oauth" };
        // An OAuth token, which names its client in `client_id`, is never a browser sign-in.
        const browser = config.browser;
        if (!browser || payload.client_id !== undefined || typeof payload.azp !== "string" || !origins.has(payload.azp)) return null;
        return payload.aud === browser.audience ? { userId: payload.sub, via: "browser" } : null;
      } catch {
        return null;
      }
    },
  };
}
