import type { AccountProblem } from "../threads/provider/ProviderAdapter.ts";

// Why reviews wait: a provider's word on the account, or the account reviews run on is gone, which
// no try fixes, only another choice.
export type PauseProblem = AccountProblem | { readonly kind: "gone"; readonly resetsAt: null };
export const ACCOUNT_GONE: PauseProblem = { kind: "gone", resetsAt: null };

// While the Claude account reviews run on can't be used, reviews that start on their own wait: until
// a usage limit resets, when it said when, or an hour, whichever is sooner, else for one try at a
// time, a minute apart at first and at most 15 minutes apart. `account` names the review account it
// failed on, so another one is tried at once. `failedAt` and `next` are on a clock that can't go back;
// `since` is when reviews first paused on this account, on the wall clock, kept across its tries.
export type AccountPause = { readonly problem: PauseProblem; readonly account: string; readonly tries: number; readonly failedAt: number; readonly next: number; readonly since: number };

const FIRST_WAIT_MS = 60_000;
const LONGEST_WAIT_MS = 15 * 60_000;
const LONGEST_RESET_WAIT_MS = 3_600_000;
// No usage limit runs longer than a week; a reset past this, or in the past, isn't believed.
const LATEST_RESET_MS = 8 * 24 * 3_600_000;

export const waitAfter = (tries: number) => Math.min(FIRST_WAIT_MS * 2 ** (tries - 1), LONGEST_WAIT_MS);

// `now` is the wall clock, which a reset is told in, and `monotonic` the clock the pause waits on.
export function pausedAfter(previous: AccountPause | null, problem: PauseProblem, account: string, now: number, monotonic: number): AccountPause {
  const again = previous !== null && previous.account === account;
  const tries = again ? previous.tries + 1 : 1;
  const resetsAt = problem.resetsAt !== null && problem.resetsAt > now && problem.resetsAt - now <= LATEST_RESET_MS ? problem.resetsAt : null;
  const wait = resetsAt === null ? waitAfter(tries) : Math.min(resetsAt - now, LONGEST_RESET_WAIT_MS);
  return { problem: problem.kind === "gone" ? problem : { ...problem, resetsAt }, account, tries, failedAt: monotonic, next: monotonic + wait, since: again ? previous.since : now };
}

const CAUSES: Record<Exclude<PauseProblem["kind"], "limit" | "gone">, { readonly cause: string; readonly fix: string }> = {
  refused: { cause: "Claude refused the server's account. Usually its plan has ended or a payment is past due.", fix: "Check the plan at claude.ai, or ask the organization's owner." },
  billing: { cause: "the server's Claude account has a billing problem.", fix: "Check its billing." },
  sign_in: { cause: "the server's Claude sign-in no longer works.", fix: "Sign in again on the server." },
  verify: { cause: "Claude wants the server's account verified.", fix: "Run `claude` with that account's login on the server to see what it asks." },
  key_refused: { cause: "the server's Claude API key was refused.", fix: "Replace it in Settings, Providers." },
  no_credit: { cause: "the server's Claude API key has no credit left.", fix: "Check its billing in the Claude Console." },
};
const ANOTHER = "Or pick another account under Settings, Reviews.";
// Said alone where the cause is told nearby, as beside the Inbox's own item.
export const PAUSED = "Reviews are paused: the Claude account on the server can't be used";

// Why reviews are paused and what to do, in the server's own words, never the provider's. A reset
// is only ever one pausedAfter believed.
export function pausedWords(problem: PauseProblem) {
  if (problem.kind === "gone") return { cause: "the account reviews run on is no longer on the server.", fix: "Pick another under Settings, Reviews." };
  const { cause, fix } =
    problem.kind === "limit"
      ? { cause: "the server's Claude account reached a usage limit.", fix: `Reviews resume after it resets${problem.resetsAt === null ? "" : `, at ${new Date(problem.resetsAt).toISOString().slice(0, 16).replace("T", " ")} UTC`}.` }
      : CAUSES[problem.kind];
  return { cause, fix: `${fix} ${ANOTHER}` };
}

// What the owner is told while reviews are paused, as one line.
export function pausedSaid(problem: PauseProblem) {
  const { cause, fix } = pausedWords(problem);
  return `Reviews are paused: ${cause} ${fix}`;
}
