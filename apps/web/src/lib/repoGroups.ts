import type { ReviewRepo } from "@runnerbox/contracts";

// The repositories the App can see, grouped by the account that owns them, each group and its
// repositories in name order, as the Repositories page and its first-visit dialog list them.
export const repoGroups = (repos: ReadonlyArray<ReviewRepo>) =>
  [...Map.groupBy(repos, ({ repo }) => repo.split("/")[0] ?? repo)]
    .map(([owner, inGroup]) => ({ owner, repos: inGroup.toSorted((a, b) => a.repo.localeCompare(b.repo)) }))
    .toSorted((a, b) => a.owner.localeCompare(b.owner));

export const repoName = (repo: string) => repo.split("/")[1] ?? repo;
