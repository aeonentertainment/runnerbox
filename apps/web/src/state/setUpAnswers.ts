import { RPC_METHODS, type RpcMethod } from "@runnerbox/contracts";
import { type AsyncResult, Atom } from "effect/reactivity";
import { answerOf } from "../lib/setUp.ts";
import { connectionStatusAtom, environmentsAtom, sessionScopesAtom } from "./connections.ts";
import { reviewInsightsAtom } from "./reviewInsights.ts";
import { reviewsAtom } from "./reviews.ts";
import { runnersExplainedAtom } from "./runners.ts";

type Get = Atom.AtomContext;

const answerFrom = <A, E>(get: Get, environmentId: string, method: RpcMethod, result: AsyncResult.AsyncResult<A, E>) =>
  answerOf(get(connectionStatusAtom(environmentId)), get(sessionScopesAtom(environmentId)), method, result);

// Every saved machine's answers on its runners and its reviews, for what Overview leaves out.
export const setUpEverywhereAtom = Atom.readable((get) =>
  get(environmentsAtom).map(({ environmentId }) => ({
    environmentId,
    runners: answerFrom(get, environmentId, RPC_METHODS.runnersExplain, get(runnersExplainedAtom(environmentId))),
    reviews: answerFrom(get, environmentId, RPC_METHODS.reviewsStatus, get(reviewsAtom(environmentId))),
  })),
);

// A machine's answers for whether Review results has anything over `days`: its reviews, and the
// reviews finished in the range, asked only while its answer has no repository with reviews on.
export const reviewResultsAnswersAtom = Atom.family(({ environmentId, days }: { readonly environmentId: string; readonly days: number }) =>
  Atom.readable((get) => {
    const reviews = answerFrom(get, environmentId, RPC_METHODS.reviewsStatus, get(reviewsAtom(environmentId)));
    const off = reviews.value !== undefined && reviews.value.problem === null && !reviews.value.repos.some((each) => each.review);
    return { reviews, finished: off ? answerFrom(get, environmentId, RPC_METHODS.reviewsInsights, get(reviewInsightsAtom({ environmentId, days }))) : null };
  }),
);
