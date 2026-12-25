import { execFileSync } from "node:child_process";
import { REPO_NAME } from "./github-client.ts";

// https://github.com/owner/name, git@github.com:owner/name and ssh://git@github.com/owner/name,
// each with or without `.git`, a user or a port, and ssh.github.com, GitHub's SSH over port 443.
const GITHUB_REMOTE = /^(?:(?:https?|ssh|git):\/\/(?:[^@/]+@)?(?:ssh\.)?github\.com(?::\d+)?\/|(?:[^@/:]+@)?github\.com:)([^/]+\/[^/]+?)(?:\.git)?\/?$/i;

// The owner/name a remote URL points at on github.com, or null for any other host.
export function githubRepoOf(url: string) {
  const repo = GITHUB_REMOTE.exec(url.trim())?.[1];
  return repo && REPO_NAME.test(repo) ? repo : null;
}

// The GitHub repository of the clone at `dir`: its origin, or its upstream when origin is a fork
// elsewhere. Null outside a clone, or when neither is on GitHub.
export function localRepo(dir: string) {
  for (const remote of ["origin", "upstream"]) {
    const repo = githubRepoOf(remoteUrl(dir, remote) ?? "");
    if (repo) return repo;
  }
  return null;
}

function remoteUrl(dir: string, remote: string) {
  try {
    return execFileSync("git", ["remote", "get-url", remote], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return null;
  }
}
