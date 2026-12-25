import { InitStop } from "../init-stop.ts";
import type { InitStep } from "../init-step.ts";
import { anonymousVisibility } from "../anonymous-visibility.ts";

// Refuses a public repository before anything is written, since anyone could run code on this
// machine through a pull request. An org's runner group needs a token to read, so `up` checks it.
export const publicRepo: InitStep = {
  id: "public-repo",
  title: "Check the repository isn't public",
  done: async () => false,
  run: async ({ answers, system, prompter }) => {
    const { scope } = await answers();
    if (!("repo" in scope)) return prompter.say(`  ${scope.org}'s runner group is checked with the token, before any runner registers.`);
    const visibility = await anonymousVisibility(scope.repo, system.fetch);
    if (visibility === "public") {
      throw new InitStop(`${scope.repo} is public, so anyone could run code on this machine by opening a pull request. runnerbox init won't set that up. docs/linux-runners.md says what a public repository needs instead.`);
    }
    if (visibility === "unknown") throw new InitStop(`GitHub didn't say whether ${scope.repo} is public, so init stops here. Run it again in a minute.`);
  },
};
