import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { exportJWK, generateKeyPair, SignJWT } from "jose";

// A stand-in for a Clerk instance's JWKS, with tokens signed here as Clerk would sign them.
export async function stubClerk() {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const requests: string[] = [];
  const server = createServer(async (request, response) => {
    requests.push(request.url ?? "");
    if (request.url === "/.well-known/jwks.json") return void response.end(JSON.stringify({ keys: [{ ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256", use: "sig" }] }));
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ sub: "user_from_userinfo" }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const token = (claims: Record<string, unknown>, lifetime = "60s", subject = "user_alice") =>
    new SignJWT(claims).setProtectedHeader({ alg: "RS256", kid: "k1" }).setIssuer(base).setSubject(subject).setIssuedAt().setExpirationTime(lifetime).sign(privateKey);
  return { base, token, requests, close: () => server.close() };
}
