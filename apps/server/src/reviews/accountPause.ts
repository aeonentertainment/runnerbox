import type { AccountProblem } from "../threads/provider/ProviderAdapter.ts";

// While the Claude account reviews run on can't be used, reviews that start on their own wait: until
// a usage limit resets, when it said when, or an hour, whichever is sooner, else for one try at a
// time, a minute apart at first and at most 15 minutes apart. `account` names the review account it
// failed on, so another one is tried at once. `failedAt` and `next` are on a clock that can't go back.
export type AccountPause = { readonly problem: AccountProblem; readonly account: string; readonly tries: number; readonly failedAt: number; readonly next: number };

const FIRST_WAIT_MS = 60_000;
const LONGEST_WAIT_MS = 15 * 60_000;
const LONGEST_RESET_WAIT_MS = 3_600_000;
// No usage limit runs longer than a week; a reset past this, or in the past, isn't believed.
const LATEST_RESET_MS = 8 * 24 * 3_600_000;

export const waitAfter = (tries: number) => Math.min(FIRST_WAIT_MS * 2 ** (tries - 1), LONGEST_WAIT_MS);

// `now` is the wall clock, which a reset is told in, and `monotonic` the clock the pause waits on.
export function pausedAfter(previous: AccountPause | null, problem: AccountProblem, account: string, now: number, monotonic: number): AccountPause {
  const tries = previous === null || previous.account !== account ? 1 : previous.tries + 1;
  const resetsAt = problem.resetsAt !== null && problem.resetsAt > now && problem.resetsAt - now <= LATEST_RESET_MS ? problem.resetsAt : null;
  const wait = resetsAt === null ? waitAfter(tries) : Math.min(resetsAt - now, LONGEST_RESET_WAIT_MS);
  return { problem: { ...problem, resetsAt }, account, tries, failedAt: monotonic, next: monotonic + wait };
}

const CAUSES: Record<Exclude<AccountProblem["kind"], "limit">, string> = {
  refused: "Claude refused the server's account. Usually its plan has ended or a payment is past due. Check the plan at claude.ai, or ask the organization's owner.",
  billing: "the server's Claude account has a billing problem. Check its billing.",
  sign_in: "the server's Claude sign-in no longer works. Sign in again on the server.",
  verify: "Claude wants the server's account verified. Run `claude` with that account's login on the server to see what it asks.",
  key_refused: "the server's Claude API key was refused. Replace it in Settings, Providers.",
  no_credit: "the server's Claude API key has no credit left. Check its billing in the Claude Console.",
};

// What the owner is told while reviews are paused, in the server's own words, never the provider's.
// A reset is only ever one pausedAfter believed.
export function pausedSaid(problem: AccountProblem) {
  const cause =
    problem.kind === "limit"
      ? `the server's Claude account reached a usage limit. Reviews resume after it resets${problem.resetsAt === null ? "" : `, at ${new Date(problem.resetsAt).toISOString().slice(0, 16).replace("T", " ")} UTC`}.`
      : CAUSES[problem.kind];
  return `Reviews are paused: ${cause} Or pick another account under Settings, Providers.`;
}
