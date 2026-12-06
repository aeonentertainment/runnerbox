import type { ReviewRepo } from "@runnerbox/contracts";

// The first visit's dialog ticks the repositories with pull requests in the last 30 days and lists
// them first, busiest first. A server that couldn't count, or is older than counting, ticks none.
const recentOf = ({ pullsIn30Days }: ReviewRepo) => pullsIn30Days ?? 0;

export const recentlyActive = (repos: ReadonlyArray<ReviewRepo>) => new Set(repos.filter((repo) => recentOf(repo) > 0).map(({ repo }) => repo));

export const busiestFirst = (repos: ReadonlyArray<ReviewRepo>) => repos.toSorted((a, b) => recentOf(b) - recentOf(a));

export const recentWords = (repo: ReviewRepo) => {
  const count = recentOf(repo);
  if (count === 0) return null;
  return count === 1 ? "1 pull request in 30 days" : `${count} pull requests in 30 days`;
};
