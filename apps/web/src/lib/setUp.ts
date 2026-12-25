import type { ConnectionState } from "@runnerbox/client-runtime";
import type { AuthScope, RpcMethod } from "@runnerbox/contracts";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { sessionMay } from "./sessionMay.ts";

// Whether something is set up on a machine, such as runners, reviews or the GitHub sign-in, as a
// page decides from it: a part is left out, or a page sends you elsewhere, only on "no". "unknown"
// is treated as before any of that: the part shows, and the sign-in counts as there.
export type SetUp = "yes" | "no" | "unknown";

// One machine's answer: whether this session may ask, the answer if one came, and whether asking
// failed or can't reach the machine now.
export type SetUpAnswer<A> = { readonly may: boolean; readonly value: A | undefined; readonly failed: boolean };

// One machine's answer from its connection and what it last sent. While it's connecting, its
// session holds no scopes yet and nothing has failed, so it's waited for; once it's disconnected,
// it can't answer now.
export function answerOf<A, E>(connection: ConnectionState["status"] | undefined, scopes: ReadonlyArray<AuthScope>, method: RpcMethod, result: AsyncResult.AsyncResult<A, E>): SetUpAnswer<A> {
  return {
    may: connection !== "connected" || sessionMay(scopes, method),
    value: Option.getOrUndefined(AsyncResult.value(result)),
    failed: AsyncResult.isFailure(result) || connection === "disconnected",
  };
}

// A page waits this long for an answer before taking it as unknown. Answers are polled and a failure
// is asked again without saying so, so a missing answer may never come.
export const UNKNOWN_AFTER_MS = 3_000;

// What one answer says. Only a good answer can say "no", through `read`, which says "unknown" for an
// answer that names a problem with itself. No permission to ask, a failure, or no answer once
// `waitedOut`, is "unknown". Null while the answer may still come.
export function setUpFrom<A>(answer: SetUpAnswer<A>, read: (value: A) => SetUp, waitedOut: boolean): SetUp | null {
  if (!answer.may || answer.failed) return "unknown";
  if (answer.value !== undefined) return read(answer.value);
  return waitedOut ? "unknown" : null;
}

// Several machines at once: "yes" if any is, else null while one may still answer, else "unknown"
// if any is, and "no" only when every one says so.
export function setUpAcross(states: ReadonlyArray<SetUp | null>): SetUp | null {
  if (states.includes("yes")) return "yes";
  if (states.includes(null)) return null;
  return states.includes("unknown") ? "unknown" : "no";
}

// What each answer says about its own thing.
export const runnersRead = ({ installs }: { readonly installs: ReadonlyArray<unknown> }): SetUp => (installs.length > 0 ? "yes" : "no");
export const reviewsRead = ({ repos, problem }: { readonly repos: ReadonlyArray<{ readonly review: boolean }>; readonly problem: string | null }): SetUp =>
  problem !== null ? "unknown" : repos.some((each) => each.review) ? "yes" : "no";
export const reviewedRead = ({ reviews }: { readonly reviews: number }): SetUp => (reviews > 0 ? "yes" : "no");
export const signInRead = ({ account }: { readonly account: string | null }): SetUp => (account !== null ? "yes" : "no");

// What a page shows from one answer over time: once something shows, it stays, so a late "no"
// never takes it away, while a "no" may turn into "yes" or "unknown" at any time, as when a runner
// starts, reviews are turned on or another machine is paired. Null keeps what was there.
export const onlyUp = (last: boolean | null, now: boolean | null) => (now === null ? last : last === true || now);
