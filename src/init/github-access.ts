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

// Whether `token` can mint runners for the scope, and the scope can't send a public repository's
// jobs here. It lists the runners (a read), runs `up`'s public check, then asks for a registration
// token (a write that needs the same permission), which registers nothing and lapses within an
// hour. Another token can fix a refusal (`retry`); a public scope or a GitHub that won't say or
// answers with an error of its own can't (`stop`).
export type TokenVerdict = { readonly ok: true } | { readonly ok: false; readonly retry: boolean; readonly reason: string };

const unreachable = (scope: RunnerScope) => ("repo" in scope ? scope.repo : scope.org);

async function ask(fetcher: typeof fetch, url: string, token: string, method: "GET" | "POST", what: string, scope: RunnerScope): Promise<TokenVerdict> {
  const response = await fetcher(url, { method, headers: githubHeaders(token), signal: AbortSignal.timeout(30_000) }).catch(() => null);
  if (!response) return { ok: false, retry: false, reason: "GitHub didn't answer, so the token isn't checked. Run init again in a minute." };
  if (response.status >= 500) return { ok: false, retry: false, reason: `GitHub answered ${response.status} to ${what}, which is GitHub's trouble, not the token's. Run init again in a minute.` };
  if (response.status === 401) return { ok: false, retry: true, reason: "GitHub doesn't accept that token." };
  if (!response.ok) return { ok: false, retry: true, reason: `GitHub answered ${response.status} to ${what}, so the token lacks the permission above or can't reach ${unreachable(scope)}.` };
  return { ok: true };
}

export async function checkToken(scope: RunnerScope, token: string, fetcher: typeof fetch, { write }: { write: boolean }): Promise<TokenVerdict> {
  const runners = `${GITHUB_API}/${"repo" in scope ? `repos/${scope.repo}` : `orgs/${scope.org}`}/actions/runners`;
  const read = await ask(fetcher, `${runners}?per_page=1`, token, "GET", "listing the runners", scope);
  if (!read.ok) return read;
  const publicScope = await refusePublicScope(scope, token, fetcher).then(
    (): TokenVerdict => ({ ok: true }),
    (error: unknown): TokenVerdict => ({ ok: false, retry: false, reason: error instanceof Error ? error.message : String(error) }),
  );
  if (!publicScope.ok || !write) return publicScope;
  return ask(fetcher, `${runners}/registration-token`, token, "POST", "a registration token, which needs Read and write, not Read-only", scope);
}
