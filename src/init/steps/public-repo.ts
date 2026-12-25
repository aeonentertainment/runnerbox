import type { Answers } from "../answers.ts";
import { anonymousVisibility } from "../anonymous-visibility.ts";
import { InitStop } from "../init-stop.ts";
import type { InitStep } from "../init-step.ts";

// Stops at a public repository, since anyone could run code on this machine through a pull
// request, and when GitHub won't say. An org's runner group needs a token to read; the GitHub step
// and `up` check it.
export async function refusePublicRepo(scope: Answers["scope"], fetcher: typeof fetch) {
  if (!("repo" in scope)) return;
  const visibility = await anonymousVisibility(scope.repo, fetcher);
  if (visibility === "public") {
    throw new InitStop(`${scope.repo} is public, so anyone could run code on this machine by opening a pull request. runnerbox init won't set that up. docs/linux-runners.md says what a public repository needs instead.`);
  }
  if (visibility === "unknown") throw new InitStop(`GitHub didn't say whether ${scope.repo} is public, so init stops here. Run it again in a minute.`);
}

// The questions refuse a public repository before saving it; this asks again on every run, in
// case it has gone public since.
export const publicRepo: InitStep = {
  id: "public-repo",
  title: "Check the repository isn't public",
  done: async () => false,
  run: async ({ answers, system }) => refusePublicRepo((await answers()).scope, system.fetch),
};
