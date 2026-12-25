import type { InboxCost, InboxCostLevel } from "@runnerbox/contracts";
import { listed, plural } from "./jobs.ts";
import type { InboxInput } from "./rules.ts";

export const SLOWER: InboxCost = { level: "slower", text: "Slower, nothing blocked" };
export const NOTHING_YET: InboxCost = { level: "nothing_yet", text: "Not blocking anything" };
// Without the GitHub sign-in, or on a repository whose pull requests weren't read, there's nothing to count.
const NOT_COUNTED: InboxCost = { level: "nothing_yet", text: "Pull requests not counted" };

export const COST_ORDER: Record<InboxCostLevel, number> = { blocking: 0, slower: 1, nothing_yet: 2 };

// The open pull requests in `repo` whose head commit is one a check failed on, or undefined when
// the repository's weren't read.
const blockedBy = (repo: string, failedOn: ReadonlySet<string>, openPulls: InboxInput["openPulls"]) => openPulls?.get(repo)?.filter((pull) => failedOn.has(pull.headSha));

// What a failing check costs: the open pull requests in `repo` whose head commit is one it failed on.
export function blockingCost(repo: string, failedOn: ReadonlySet<string>, openPulls: InboxInput["openPulls"]): InboxCost {
  const blocked = blockedBy(repo, failedOn, openPulls);
  if (blocked === undefined) return NOT_COUNTED;
  return blocked.length === 0 ? NOTHING_YET : { level: "blocking", text: `Blocking ${plural(blocked.length, "pull request")}` };
}

// The signed-in user's own open pull requests in `repo` a check failed on, "#41 and #43", or null
// when there are none or who is signed in isn't known.
export function ownBlocked(repo: string, failedOn: ReadonlySet<string>, { openPulls, login }: Pick<InboxInput, "openPulls" | "login">): InboxCost | null {
  if (!login) return null;
  const own = (blockedBy(repo, failedOn, openPulls) ?? []).filter((pull) => pull.author.toLowerCase() === login.toLowerCase());
  if (own.length === 0) return null;
  const numbers = listed(own.toSorted((a, b) => a.number - b.number).map((pull) => `#${pull.number}`));
  return { level: "blocking", text: `Blocking your ${own.length === 1 ? "pull request" : "pull requests"} ${numbers}` };
}
