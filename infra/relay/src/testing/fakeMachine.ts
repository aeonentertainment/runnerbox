import { generateSigningKeyPair, signJwt, verifyJwt } from "@runnerbox/connect/jwt";
import { CONNECT_TYP, type ConnectRole, environmentAudience } from "@runnerbox/contracts";
import { decodeJwt } from "jose";

// Linked machines behind their tunnels, answering the relay's mint and health requests as a server
// that knows owners does: it checks the relay's signature and signs back whom it minted for, the
// role and that role's scopes. `seen` holds each request's claims; `grant` lets a test change what a
// machine says it granted, as a machine with another table or a forged answer would.

type Grant = { memberId?: string; owner?: unknown; role?: ConnectRole; scopes?: string[] };
const SCOPES: Record<ConnectRole, string[]> = { member: ["history:read", "runners:read"], admin: ["history:read", "runners:read", "reviews:configure"] };

export function fakeMachines(relay: { issuer: string; publicKey: string }) {
  const keys = new Map<string, Awaited<ReturnType<typeof generateSigningKeyPair>>>();
  const seen: Array<Record<string, unknown>> = [];
  const hooks: { grant: (asked: Grant) => Grant } = { grant: (asked) => asked };

  const answer = async (path: string, proof: string) => {
    const environmentId = String(decodeJwt(proof).environmentId);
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
