import { generateSigningKeyPair, signJwt, verifyJwt } from "@runnerbox/connect/jwt";
import { CONNECT_TYP, type ConnectRole, environmentAudience } from "@runnerbox/contracts";
import { decodeJwt } from "jose";

// Linked machines behind their tunnels, answering the relay's mint and health requests as a server
// that knows owners does: it checks the relay's signature and signs back whom it minted for, the
// role and that role's scopes. `seen` holds each request's claims; `grant` lets a test change what a
// machine says it granted, as a machine with another table or a forged answer would. `pushes` holds
// the revokes and unlink notices it accepted, and a machine in `offline` answers nothing.

type Grant = { memberId?: string; owner?: unknown; role?: ConnectRole; scopes?: string[] };
const SCOPES: Record<ConnectRole, string[]> = { member: ["history:read", "runners:read"], admin: ["history:read", "runners:read", "reviews:configure"] };

export function fakeMachines(relay: { issuer: string; publicKey: string }) {
  const keys = new Map<string, Awaited<ReturnType<typeof generateSigningKeyPair>>>();
  const seen: Array<Record<string, unknown>> = [];
  const hooks: { grant: (asked: Grant) => Grant } = { grant: (asked) => asked };

  const pushes: Array<{ path: string; claims: Record<string, unknown> }> = [];
  const offline = new Set<string>();

  // A revoke or an unlink notice the relay sends on its own: checked like a mint request, then
  // recorded. A revoke ends one session here, as if the member held one.
  const pushed = async (path: string, proof: string, environmentId: string) => {
    const typ = path.endsWith("/revoke") ? CONNECT_TYP.revoke : CONNECT_TYP.unlinked;
    const claims = await verifyJwt({ publicKey: relay.publicKey, token: proof, typ, issuer: relay.issuer, audience: environmentAudience(environmentId), now: Date.now() }).catch(() => null);
    if (!claims) return new Response(null, { status: 401 });
    pushes.push({ path, claims });
    return Response.json(typ === CONNECT_TYP.revoke ? { revoked: 1 } : { ok: true });
  };

  const answer = async (path: string, proof: string) => {
    const environmentId = String(decodeJwt(proof).environmentId);
    if (offline.has(environmentId)) throw new TypeError("fetch failed");
    if (path === "/api/connect/revoke" || path === "/api/connect/unlinked") return keys.has(environmentId) ? pushed(path, proof, environmentId) : new Response(null, { status: 401 });
    const key = keys.get(environmentId);
    const mint = path.endsWith("/mint");
    const claims = key
      ? await verifyJwt({ publicKey: relay.publicKey, token: proof, typ: mint ? CONNECT_TYP.mintRequest : CONNECT_TYP.healthRequest, issuer: relay.issuer, audience: environmentAudience(environmentId), now: Date.now() }).catch(() => null)
      : null;
    if (!key || !claims) return new Response(null, { status: 401 });
    seen.push(claims);
    const iat = Math.floor(Date.now() / 1000);
    const signed = { iss: environmentAudience(environmentId), aud: relay.issuer, sub: environmentId, jti: crypto.randomUUID(), iat, exp: iat + 60, environmentId, requestNonce: claims.nonce };
    if (!mint) {
      const checkedAt = new Date().toISOString();
      const proof = await signJwt({ privateKey: key.privateKey, typ: CONNECT_TYP.healthResponse, payload: { ...signed, checkedAt } });
      return Response.json({ checkedAt, descriptor: { environmentId, label: "example", serverVersion: "0.0.0", protocolVersion: 1 }, proof });
    }
    const role = claims.role === "admin" ? "admin" : "member";
    const grant = hooks.grant({ memberId: String(claims.sub), ...(claims.owner ? { owner: claims.owner } : {}), role, scopes: SCOPES[role] });
    const credential = `CRED-${crypto.randomUUID()}`;
    const answerProof = await signJwt({ privateKey: key.privateKey, typ: CONNECT_TYP.mintResponse, payload: { ...signed, clientProofKeyThumbprint: claims.clientProofKeyThumbprint, credential, ...grant } });
    return Response.json({ credential, expiresAt: new Date((iat + 60) * 1000).toISOString(), proof: answerProof });
  };

  return {
    seen,
    hooks,
    pushes,
    offline,
    async add(environmentId: string) {
      const pair = await generateSigningKeyPair();
      keys.set(environmentId, pair);
      return pair;
    },
    // The relay's `fetch` for anything sent through a tunnel.
    async fetch(input: RequestInfo | URL, init?: RequestInit) {
      const url = new URL(input instanceof Request ? input.url : input);
      const { proof } = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as { proof: string };
      return answer(url.pathname, proof);
    },
  };
}
