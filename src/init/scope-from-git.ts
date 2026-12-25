import { REPO_NAME } from "../github/github-client.ts";

// The GitHub repository a clone's `origin` points at, as owner/name, from an HTTPS or SSH URL.
export function repoFromRemote(url: string) {
  const match = /^(?:https:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([^/]+\/[^/]+?)(?:\.git)?\/?$/.exec(url.trim());
  const repo = match?.[1];
  return repo && REPO_NAME.test(repo) ? repo : null;
}
