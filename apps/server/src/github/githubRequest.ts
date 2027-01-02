import { githubHeaders } from "runnerbox/src/github/github-client.ts";

export type GitHubReply =
  | { readonly kind: "ok"; readonly body: unknown }
  // GitHub didn't take the token (401), or says there's nothing there for it (404).
  | { readonly kind: "refused"; readonly status: 401 | 404 }
  // `status` is GitHub's, or null when no answer came. `limited` when it was a 403 or 429 for a rate
  // limit, primary or secondary, not for a permission.
  | { readonly kind: "error"; readonly message: string; readonly status: number | null; readonly limited?: true };

// How long a request may take; one still unanswered by then may or may not have been done.
export const GITHUB_REQUEST_TIMEOUT_MS = 15_000;

// One request with the signed-in user's token, to the one API host. A redirect is never followed,
// so the token can't be sent anywhere else. Callers build paths only from checked names and numbers GitHub gave.
// `signal` lets a caller that stops waiting end the request too.
export async function githubRequest(apiBase: string, method: "GET" | "POST" | "PATCH" | "DELETE", path: string, token: string, body?: object, signal?: AbortSignal): Promise<GitHubReply> {
  try {
    const response = await fetch(`${apiBase}/${path}`, {
      method,
      headers: { ...githubHeaders(token), ...(body ? { "Content-Type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      redirect: "manual",
      signal: AbortSignal.any([AbortSignal.timeout(GITHUB_REQUEST_TIMEOUT_MS), ...(signal ? [signal] : [])]),
    });
    // A 204, as a variable written or deleted answers, has no body.
    if (response.ok) return { kind: "ok", body: await response.json().catch(() => null) };
    if (response.status === 401 || response.status === 404) return { kind: "refused", status: response.status };
    const limited = response.status === 429 || (response.status === 403 && (Number(response.headers.get("retry-after")) > 0 || response.headers.get("x-ratelimit-remaining") === "0" || /rate limit/i.test(await response.text().catch(() => ""))));
    return { kind: "error", message: `GitHub answered ${response.status}`, status: response.status, ...(limited ? { limited: true } : {}) };
  } catch (error) {
    return { kind: "error", message: error instanceof Error ? error.name : "the request failed", status: null };
  }
}
