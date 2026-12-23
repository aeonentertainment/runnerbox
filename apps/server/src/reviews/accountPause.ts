import type { AccountProblem } from "../threads/provider/ProviderAdapter.ts";

// While the Claude account reviews run on can't be used, reviews that start on their own wait: until
// a usage limit resets, when it said when, else for one try at a time, a minute apart at first and
// at most 15 minutes apart. `account` names the review account it failed on, so another one is tried at once.
export type AccountPause = { readonly problem: AccountProblem; readonly account: string; readonly tries: number; readonly failedAt: number; readonly next: number };

const FIRST_WAIT_MS = 60_000;
const LONGEST_WAIT_MS = 15 * 60_000;

export const waitAfter = (tries: number) => Math.min(FIRST_WAIT_MS * 2 ** (tries - 1), LONGEST_WAIT_MS);

export function pausedAfter(previous: AccountPause | null, problem: AccountProblem, account: string, now: number): AccountPause {
  const tries = previous === null || previous.account !== account ? 1 : previous.tries + 1;
  const reset = problem.resetsAt !== null && problem.resetsAt > now ? problem.resetsAt : null;
  return { problem, account, tries, failedAt: now, next: reset ?? now + waitAfter(tries) };
}

// What the owner is told while reviews are paused, in the server's own words, never the provider's.
export function pausedSaid(problem: AccountProblem) {
  const another = "or pick another account under Settings, Providers";
  switch (problem.kind) {
    case "plan":
      return `Reviews are paused: the Claude account on the server can't be used, as its plan has ended or a payment is past due. Renew it, ${another}. They start again on their own once it works.`;
    case "sign_in":
      return `Reviews are paused: the Claude account on the server is signed out or its sign-in has expired. Sign in again on the server, ${another}. They start again on their own once it works.`;
    case "limit": {
      const at = problem.resetsAt === null ? "" : ` at ${new Date(problem.resetsAt).toISOString().slice(0, 16).replace("T", " ")} UTC`;
      return `Reviews are paused: the Claude account on the server has reached its usage limit. They start again on their own once it resets${at}, or ${another}.`;
    }
  }
}
