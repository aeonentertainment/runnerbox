import * as Schema from "effect/Schema";
import { importPKCS8, SignJWT } from "jose";
import { type GitHubRequest, readAnswer, repositoryPath } from "./githubApi.ts";
import { Refusal } from "./http.ts";

// Acting as the App: a short JWT signed with its private key, traded at GitHub for an installation
// token cut down to one repository and the two permissions a bot pass needs. Neither the JWT nor
// the token is kept or logged.

export const PASS_PERMISSIONS = { pull_requests: "write", statuses: "write" } as const;

const Installation = Schema.Struct({ id: Schema.Number });
const Minted = Schema.Struct({ token: Schema.String, expires_at: Schema.String });

// RS256 through Web Crypto, issued by the App's client ID. Backdated a minute for clock drift, and
// ending nine minutes from now, inside GitHub's ten.
async function appJwt(app: { clientId: string; privateKey: string }, nowMs: number) {
  const key = await importPKCS8(app.privateKey, "RS256").catch(() => {
    throw new Refusal(500, "app_key_invalid");
  });
  const iat = Math.floor(nowMs / 1000) - 60;
  return new SignJWT({}).setProtectedHeader({ alg: "RS256", typ: "JWT" }).setIssuer(app.clientId).setIssuedAt(iat).setExpirationTime(iat + 600).sign(key);
}

// GitHub refusing the App's own JWT means the operator's key or client ID is wrong, not the caller.
const appRefused = (response: Response) => {
  if (response.status === 401) throw new Refusal(500, "app_key_invalid");
};

export async function installationToken(github: GitHubRequest, app: { clientId: string; privateKey: string }, repository: { id: number; fullName: string }, nowMs: number) {
  const jwt = await appJwt(app, nowMs);
  const found = await github(`${repositoryPath(repository.fullName)}/installation`, jwt);
  appRefused(found);
  if (found.status !== 200) throw new Refusal(404, "not_installed");
  const { id } = await readAnswer(found, Installation);
  const minted = await github(`/app/installations/${id}/access_tokens`, jwt, { method: "POST", body: { repository_ids: [repository.id], permissions: PASS_PERMISSIONS } });
  appRefused(minted);
  // The installation wasn't granted one of the permissions asked for.
  if (minted.status === 403 || minted.status === 422) throw new Refusal(403, "app_missing_permission");
  if (!minted.ok) throw new Refusal(502, "github_unavailable");
  const token = await readAnswer(minted, Minted);
  return { token: token.token, expiresAt: token.expires_at };
}
