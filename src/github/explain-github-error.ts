import { GitHubResponseError } from "./github-response-error.ts";

const clean = (text: string) => text.replace(/[\p{Cc}\p{Cf}]/gu, "").slice(0, 200);

// One sentence on why GitHub didn't give a repository's Actions history, and what to do.
export function explainGitHubError(error: unknown, repo: string, signedIn: boolean) {
  if (error instanceof GitHubResponseError) {
    if (error.status === 404) {
      return signedIn
        ? `GitHub has no repository ${repo} that this token can see. Check the name, or that the token can read it.`
        : `GitHub has no public repository ${repo}. If it's private, run \`gh auth login\` or set GITHUB_TOKEN to a token that can read its Actions.`;
    }
    if (error.status === 401) return "GitHub didn't accept the token. Run `gh auth login` again, or set GITHUB_TOKEN to a token that works.";
    if (error.status === 403) {
      return `This token can't read ${repo}'s Actions${error.detail ? ` (GitHub says "${clean(error.detail)}")` : ""}. It needs read access to Actions.`;
    }
    return `GitHub answered ${error.status} for ${repo}. Try again in a minute.`;
  }
  // fetch fails with a TypeError whose cause names the network error.
  if (error instanceof TypeError && error.cause instanceof Error) return `Couldn't reach GitHub (${"code" in error.cause ? String(error.cause.code) : error.cause.message}).`;
  return error instanceof Error ? error.message : String(error);
}
