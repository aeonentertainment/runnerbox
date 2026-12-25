import { GITHUB_API, githubHeaders } from "../github/github-client.ts";
import { refusePublicScope } from "../github/public-scope.ts";
import type { RunnerScope } from "../github/runner-registration.ts";

// What a token needs, and nothing more: for a repository, its Administration permission, since
// GitHub has no narrower one that mints runners there; for an org, its self-hosted runners.
export function tokenAdvice(scope: RunnerScope) {
  const [owner, name] = "repo" in scope ? scope.repo.split("/") : [scope.org];
  const permission = "repo" in scope ? `Repository permissions, Administration: Read and write` : `Organization permissions, Self-hosted runners: Read and write`;
  return [
    "Make a fine-grained token at https://github.com/settings/personal-access-tokens/new with:",
    `  Resource owner: ${owner}`,
    ...("repo" in scope ? [`  Repository access: Only select repositories, ${name}`] : []),
    `  ${permission}`,
    "  Nothing else.",
    "It stays on this machine, readable only by you, and only up uses it. The VM never sees it.",
  ];
}

// Whether `token` can list the scope's runners, which only that permission allows, and the scope
// can't send a public repository's jobs here. Another token can fix a refusal (`retry`), but not a
// public scope or a GitHub that won't say (`stop`).
export type TokenVerdict = { readonly ok: true } | { readonly ok: false; readonly retry: boolean; readonly reason: string };

export async function checkToken(scope: RunnerScope, token: string, fetcher: typeof fetch): Promise<TokenVerdict> {
  const path = "repo" in scope ? `repos/${scope.repo}` : `orgs/${scope.org}`;
  const response = await fetcher(`${GITHUB_API}/${path}/actions/runners?per_page=1`, { headers: githubHeaders(token), signal: AbortSignal.timeout(30_000) }).catch(() => null);
  if (!response) return { ok: false, retry: false, reason: "GitHub didn't answer, so the token isn't checked. Run init again in a minute." };
  if (response.status === 401) return { ok: false, retry: true, reason: "GitHub doesn't accept that token." };
  if (!response.ok) return { ok: false, retry: true, reason: `GitHub answered ${response.status} to listing the runners, so the token lacks the permission above or can't reach ${"repo" in scope ? scope.repo : scope.org}.` };
  return refusePublicScope(scope, token, fetcher).then(
    (): TokenVerdict => ({ ok: true }),
    (error: unknown): TokenVerdict => ({ ok: false, retry: false, reason: error instanceof Error ? error.message : String(error) }),
  );
}
