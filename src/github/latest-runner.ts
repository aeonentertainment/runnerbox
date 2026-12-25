import { type } from "arktype";
import { GITHUB_API } from "./github-client.ts";
import { RUNNER_VERSION } from "./runner-registration.ts";

const Release = type({ tag_name: "string", published_at: "string" });

// The newest GitHub Actions runner release and when it came out, from its public repository, so it
// needs no token. Null when GitHub doesn't give one.
export async function latestRunner() {
  const response = await fetch(`${GITHUB_API}/repos/actions/runner/releases/latest`, { headers: { accept: "application/vnd.github+json" }, signal: AbortSignal.timeout(15_000) });
  if (!response.ok) return null;
  const body = Release(await response.json());
  if (body instanceof type.errors) return null;
  const version = body.tag_name.replace(/^v/, "");
  return RUNNER_VERSION.test(version) ? { version, releasedAt: body.published_at } : null;
}
