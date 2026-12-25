import { type } from "arktype";
import { GITHUB_API } from "../github/github-client.ts";

const Repository = type({ private: "boolean" });

// What GitHub tells anyone about a repository. Only a public one answers without a token, so a 404
// means private or missing, and anything else means it can't tell: init stops rather than guess.
export async function anonymousVisibility(repo: string, fetcher: typeof fetch = fetch): Promise<"public" | "not_public" | "unknown"> {
  const response = await fetcher(`${GITHUB_API}/repos/${repo}`, { headers: { Accept: "application/vnd.github+json" }, signal: AbortSignal.timeout(15_000) }).catch(() => null);
  if (response?.status === 404) return "not_public";
  if (!response?.ok) return "unknown";
  const body = Repository(await response.json().catch(() => null));
  if (body instanceof type.errors) return "unknown";
  return body.private ? "not_public" : "public";
}
