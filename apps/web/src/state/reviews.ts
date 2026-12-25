import { receivedReviews, receivedView, type ReviewsView } from "@runnerbox/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { AsyncResult, Atom } from "effect/reactivity";
import { polled } from "../lib/polled.ts";
import { awaitsPosting } from "../lib/awaitsPosting.ts";
import { going } from "../lib/reviewWords.ts";
import { capabilitiesOf } from "../lib/serverCapabilities.ts";
import { capabilitiesAtom, connectedAtom, environmentsAtom, serverMethodsAtom } from "./connections.ts";
import { accountAtom } from "./github.ts";

// Each machine's reviews as atoms: the repositories its GitHub App is installed on, their open pull
// requests with each one's newest review, and one pull request's reviews as the machine keeps them.

// How long an answer outlives the last page that read it, so coming back shows it at once.
const KEPT = "5 minutes";

const reviewing = (view: ReviewsView) => view.pulls.some((pull) => going(pull.review));

// The view as the server last sent it, on a server that has reviews: pushed whenever it changes,
// or, from a server older than the push, asked every half minute, since pull requests change on
// GitHub's own time, and every few seconds while a review runs. Either way it's asked again at once
// when the machine signs in to GitHub as someone else, since that's what it reads through. A pushed
// stream that fails is followed again half a minute later.
const askedAtom = Atom.family((environmentId: string) =>
  Atom.make((get) => {
    get(accountAtom(environmentId));
    const connection = get(connectedAtom(environmentId));
    const capabilities = get(capabilitiesAtom(environmentId));
    if (connection === null || !capabilities.reviews) return Stream.never;
    // A local model's reviews come apart from the others, and are put back here.
    if (capabilities.reviewsPush) return connection.client["reviews.subscribe"]().pipe(Stream.map(receivedView), Stream.retry(Schedule.spaced("30 seconds")));
    return polled(connection.client["reviews.status"]().pipe(Effect.map(receivedView)), "30 seconds", { every: "3 seconds", when: reviewing });
  }).pipe(Atom.setIdleTTL(KEPT)),
);

// The view, which a settings change also writes: `reviews.setRepo` and `reviews.setModel` answer
// with the view as it now is, which shows until the next answer. Refreshing asks again at once.
export const reviewsAtom = Atom.family((environmentId: string) =>
  Atom.writable(
    (get) => get(askedAtom(environmentId)),
    (ctx, view: ReviewsView) => ctx.setSelf(AsyncResult.success(receivedView(view))),
    (refresh) => refresh(askedAtom(environmentId)),
  ).pipe(Atom.setIdleTTL(KEPT)),
);

// Every saved machine's view, where it has one. `older` is true for a machine whose server answers
// without reviews, so a page can say to update it.
export const reviewsEverywhereAtom = Atom.readable((get) =>
  get(environmentsAtom).map((environment) => {
    const methods = AsyncResult.value(get(serverMethodsAtom(environment.environmentId)));
    return {
      environment,
      view: Option.getOrUndefined(AsyncResult.value(get(reviewsAtom(environment.environmentId)))),
      older: Option.isSome(methods) && !capabilitiesOf(methods.value).reviews,
    };
  }),
);

type PullKey = { readonly environmentId: string; readonly repo: string; readonly number: number };

// One pull request's newest review as its machine's view lists it, open or merged, as one string,
// so its reviews are asked again when a review starts or finishes there, and not on every answer.
const newestListedAtom = Atom.family(({ environmentId, repo, number }: PullKey) =>
  Atom.readable((get) => {
    const view = Option.getOrUndefined(AsyncResult.value(get(reviewsAtom(environmentId))));
    const listed = [...(view?.pulls ?? []), ...(view?.merged ?? [])];
    const review = listed.find((pull) => pull.repo === repo && pull.number === number)?.review;
    return review === undefined ? "" : `${review.id} ${review.state}`;
  }),
);

// The machine's posting switches, which say whether a finished review is still to post.
const postingAtom = Atom.family((environmentId: string) =>
  Atom.readable((get) => {
    const view = Option.getOrUndefined(AsyncResult.value(get(reviewsAtom(environmentId))));
    return view === undefined ? undefined : { repos: view.repos, ...(view.localPosting === undefined ? {} : { localPosting: view.localPosting }) };
  }),
);

// How many more asks a finished review gets to say how its posting went, a minute's worth.
const POSTING_ASKS = 20;

// One pull request's reviews as the machine that ran them keeps them, the newest first. Asked
// again when the machine's view lists a new review or state for it, and every few seconds while
// the newest is still going, or is done but still to say how its posting went: after that a
// finished review never changes. A failed ask is tried twice more before the failure shows,
// beside what it last answered.
export const pullReviewsAtom = Atom.family((key: PullKey) =>
  Atom.make((get) => {
    get(newestListedAtom(key));
    const connection = get(connectedAtom(key.environmentId));
    if (connection === null) return Stream.never;
    const posting = get(postingAtom(key.environmentId));
    let asked = 0;
    return Stream.fromEffectSchedule(connection.client["reviews.read"]({ repo: key.repo, number: key.number }).pipe(Effect.map(receivedReviews)), Schedule.spaced("3 seconds")).pipe(
      Stream.takeUntil((kept) => {
        const newest = kept.reviews[0];
        if (going(newest)) return false;
        if (!awaitsPosting(newest, posting)) return true;
        asked += 1;
        return asked >= POSTING_ASKS;
      }),
      Stream.retry(Schedule.max([Schedule.spaced("3 seconds"), Schedule.recurs(2)])),
    );
  }).pipe(Atom.setIdleTTL(KEPT)),
);

// Of the machines named in `environmentIds`, joined by spaces, the one holding the pull request's
// newest review, as pullsEverywhere.ts picks for an open one, or null when none has one; and
// whether every one of them has answered or failed, so nothing is offered before the holder is
// known. For a pull request no machine lists, as it merged or closed.
export const newestHolderAtom = Atom.family(({ environmentIds, repo, number }: { readonly environmentIds: string; readonly repo: string; readonly number: number }) =>
  Atom.readable((get) => {
    const answers = environmentIds.split(" ").map((environmentId) => ({ environmentId, kept: get(pullReviewsAtom({ environmentId, repo, number })) }));
    const held = answers.flatMap(({ environmentId, kept }) => {
      const newest = Option.getOrUndefined(AsyncResult.value(kept))?.reviews[0];
      return newest === undefined ? [] : [{ environmentId, at: newest.startedAt }];
    });
    return { holder: held.toSorted((a, b) => b.at.localeCompare(a.at))[0]?.environmentId ?? null, answered: answers.every(({ kept }) => !AsyncResult.isInitial(kept)) };
  }),
);

type DiffKey = PullKey & { readonly headSha: string };

// The diff a review of a pull request read, or null where there's none to show: an older server, a
// session that may not read the code, or one too big to send. A commit's diff never changes, so
// it's asked once.
export const reviewDiffAtom = Atom.family(({ environmentId, repo, number, headSha }: DiffKey) =>
  Atom.make((get) => {
    const connection = get(connectedAtom(environmentId));
    if (connection === null) return Effect.never;
    if (!get(capabilitiesAtom(environmentId)).reviewDiff) return Effect.succeed(null);
    return connection.client["reviews.diff"]({ repo, number, headSha }).pipe(Effect.map((answer) => answer.diff));
  }).pipe(Atom.setIdleTTL(KEPT)),
);
