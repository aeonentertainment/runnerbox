import type { createGitHubClient } from "runnerbox/src/github/github-client.ts";

type Client = ReturnType<typeof createGitHubClient>;

// The core's client, noting on the way whether the repository is private: every run GitHub lists
// says, so a read learns it with no request of its own. `private()` is undefined until a run came.
export function noteVisibility(client: Client) {
  let seen: boolean | undefined;
  const source: Client = {
    ...client,
    async *runs(repo, since, until) {
      for await (const page of client.runs(repo, since, until)) {
        seen ??= page.runs.find((run) => run.repository !== undefined)?.repository?.private;
        yield page;
      }
    },
  };
  return { source, private: () => seen };
}

// What a read covered, with the repository's visibility when it learned it.
export const withVisibility = <C extends { since: string; through: string }>(covered: C, visibility: boolean | undefined) => (visibility === undefined ? covered : { ...covered, private: visibility });
