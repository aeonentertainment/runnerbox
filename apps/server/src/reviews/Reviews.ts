import { join } from "node:path";
import { DEFAULT_REVIEW_LIMITS, DEFAULT_REVIEW_RULES, type GitHubError, type MergedPullRequest, noneReviewed, type RecentPulls, type PullRequest, type Review, ReviewError, type ReviewInsights, ReviewLimits, ReviewRules, type ReviewsView } from "@runnerbox/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { type Session, viaConnect } from "../auth/AuthStore.ts";
import * as CloudLink from "../cloud/CloudLink.ts";
import { writeFileAtomic } from "../config/atomicWrite.ts";
import * as ServerPaths from "../config/ServerPaths.ts";
import * as GitHub from "../github/GitHub.ts";
import { createGitHubReader } from "../github/githubReader.ts";
import { githubRequest } from "../github/githubRequest.ts";
import { QueueConfig } from "../runners/QueueConfig.ts";
import { type ListedPull, ruleSkipOf, skipOf } from "./autoReview.ts";
import * as PullChecks from "./PullChecks.ts";
import { type MergedRead, readMerged } from "./mergedPulls.ts";
import { cappedMerged, mergedShown } from "./mergedShown.ts";
import { MERGED_LOOK_BACK_MS, type MergedPull } from "./owedReviews.ts";
import { pullsOf } from "./pullRequests.ts";
import { makeRecentPulls } from "./recentPulls.ts";
import { reviewInsights } from "./reviewInsights.ts";
import { summaryOf } from "./reviewSummary.ts";
import { DEFAULT_REVIEW_MODEL, offersReviewModel, REVIEW_MODELS } from "./reviewModels.ts";
import { MISSING_FOR_MS } from "./ReviewStatus.ts";
import * as ReviewStore from "./ReviewStore.ts";

// Which repositories the owner turned reviews on for, the model that reviews, and the owner's rules
// and limits, in `.server/reviews.json`, and the open pull requests on them, each with its newest
// review. GitHub is asked when a client asks or the inbox lists, at most every 20 seconds, with the
// last ETag for each repository, so a list that hasn't changed costs nothing against the owner's
// budget. Each pull request carries its head commit's checks (PullChecks.ts). What merged owing a
// review comes from the pass's own reads (mergedShown.ts).

// `since` is when each repository's reviews were turned on, which decides the pull requests reviewed unasked.
// `post` is the repositories whose reviews are posted on their pull requests. Turning reviews on
// never adds one: a comment under the owner's name is their own choice, made with its own switch.
// `limits` is left out until the owner changes one, so a file from before limits reads as the
// defaults, and stays version 1 so a server from before them still reads the file, ignoring the key.
// `account` is the account reviews run on; ReviewRuns writes it out the first time it's missing.
const SettingsFile = Schema.Struct({ v: Schema.Literal(1), repos: Schema.Array(Schema.String), model: Schema.optionalKey(Schema.String), account: Schema.optionalKey(Schema.String), since: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)), post: Schema.optionalKey(Schema.Array(Schema.String)), rules: Schema.optionalKey(ReviewRules), limits: Schema.optionalKey(ReviewLimits) });
type SettingsFile = typeof SettingsFile.Type;
const decodeFile = Schema.decodeUnknownEffect(Schema.fromJsonString(SettingsFile));
const NONE: SettingsFile = { v: 1, repos: [] };
// A repository's open pull requests are read 100 to a page, at most 3 pages: past 300 the oldest
// updated are left out of the view and the pass, and the inbox doesn't count the repository.
const PULLS_PAGE = 100;
const PULL_PAGES = 3;
// GitHub is asked for the lists at most this often, however often clients ask: an app polls faster
// while a review runs, and nothing stops a client asking in a loop.
export const PULLS_FRESH_MS = 20_000;
// `partial` names the repositories whose open pull requests weren't all read: a page GitHub didn't
// give, or every page full.
type Looked = { readonly at: number; readonly repos: string; readonly pulls: ReadonlyArray<ListedPull>; readonly problem: string | null; readonly partial: ReadonlyArray<string> };
// Nobody waits on the merged pull requests, so a repository's are read again only 5 minutes on,
// 20 seconds after a read GitHub didn't give, or once an open one has left the open list since.
const MERGED_FRESH_MS = 5 * 60_000;

export type May = { readonly configure: boolean; readonly review: boolean };
type Caller = Pick<Session, "proofKeyThumbprint" | "keyFrom">;

// GitHub account names are case-insensitive.
const inAccounts = (accounts: ReadonlyArray<string>, repo: string) => {
  const account = repo.split("/")[0]?.toLowerCase();
  return accounts.some((login) => login.toLowerCase() === account);
};

// A review can't go on without the sign-in, whatever kept it from being read.
export const withoutGitHub = (error: GitHubError) => new ReviewError({ reason: error.reason === "unreadable" ? "unreadable" : error.reason === "github_unreachable" ? "github_unreachable" : "not_connected" });

export class Reviews extends Context.Service<
  Reviews,
  {
    // `may` is what the asking session may do, which every view says back.
    readonly status: (may: May) => Effect.Effect<ReviewsView, ReviewError>;
    // Through Connect, every write that names a repository needs its account on the owner's approved
    // list; `approved` is that check, for writes kept elsewhere.
    readonly approved: (repo: string, caller: Caller) => Effect.Effect<void, ReviewError>;
    readonly setRepo: (repo: string, review: boolean, may: May, caller: Caller) => Effect.Effect<ReviewsView, ReviewError>;
    // Whether a repository's finished reviews are posted on their pull requests. Only one with reviews on can be.
    readonly setPost: (repo: string, post: boolean, may: May, caller: Caller) => Effect.Effect<ReviewsView, ReviewError>;
    readonly setModel: (model: string, may: May) => Effect.Effect<ReviewsView, ReviewError>;
    // Records the account reviews run on. ReviewRuns checks it can review first.
    readonly setAccount: (accountId: string) => Effect.Effect<void, ReviewError>;
    // Rules reach every repository with reviews on, so through Connect they change only while each
    // of those is in an approved account.
    readonly setRules: (rules: ReviewRules, may: May, caller: Caller) => Effect.Effect<ReviewsView, ReviewError>;
    readonly setLimits: (limits: ReviewLimits, may: May) => Effect.Effect<ReviewsView, ReviewError>;
    // What a review starts from: the repositories with reviews on, the ones that post, the model, the
    // account when one is recorded, the owner's rules and limits.
    readonly settings: Effect.Effect<{ readonly repos: ReadonlyArray<string>; readonly post: ReadonlyArray<string>; readonly model: string; readonly account: string | undefined; readonly rules: ReviewRules; readonly limits: ReviewLimits }, ReviewError>;
    // The open pull requests on the repositories with reviews on, asked of GitHub now, and when each
    // repository was turned on. Empty when the server isn't signed in. For the pass that reviews unasked.
    // `whole` names the repositories whose open pull requests were all read. `merged` is the pull
    // requests that merged there in the last MERGED_LOOK_BACK_MS, and `mergedWhole` names the
    // repositories each of whose merges was read.
    readonly open: Effect.Effect<
      { readonly pulls: ReadonlyArray<ListedPull>; readonly whole: ReadonlyArray<string>; readonly merged: ReadonlyArray<MergedPull>; readonly mergedWhole: ReadonlyArray<string>; readonly since: Readonly<Record<string, string>>; readonly rules: ReviewRules },
      ReviewError
    >;
    // Each open pull request's number, author and head commit, by repository with reviews on, from
    // the same look the view uses, without reviews or checks. Null without the sign-in; a repository
    // whose list couldn't be read or may be cut short is left out. For the
    // inbox, which counts the pull requests a failing check blocks and tells the owner's own.
    readonly heads: Effect.Effect<ReadonlyMap<string, ReadonlyArray<Pick<ListedPull, "number" | "author" | "headSha">>> | null, ReviewError>;
    // Each repository's pull requests opened in the last 30 days, while none the App can see has
    // reviews on (empty otherwise), for picking which to turn on; through Connect, only approved accounts.
    // Null when no answer came within the ask's limit.
    readonly recentPulls: (caller: Caller) => Effect.Effect<RecentPulls | null, ReviewError>;
    // What finished reviews found over the last `days`, from the reviews kept here.
    readonly insights: (days: number) => Effect.Effect<ReviewInsights, ReviewError>;
    // For the inbox, on the view's repositories: its merged rows, uncapped (null when unknown), and
    // every review kept there.
    readonly afterMerging: Effect.Effect<{ readonly merged: ReadonlyArray<MergedPullRequest> | null; readonly kept: ReadonlyArray<Review> }, ReviewError>;
    // Counts up when the view may have changed here: a setting saved, or a look that read GitHub.
    readonly changed: Stream.Stream<number>;
  }
>()("runnerbox/server/reviews/Reviews") {}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const { serverDir } = yield* ServerPaths.ServerPaths;
  const { apiBase } = yield* QueueConfig;
  const github = yield* GitHub.GitHub;
  const reach = github.reach.pipe(Effect.mapError(withoutGitHub));
  const store = yield* ReviewStore.ReviewStore;
  const checks = yield* PullChecks.PullChecks;
  const cloud = yield* CloudLink.CloudLink;
  const reader = createGitHubReader(apiBase);
  const askRecent = yield* makeRecentPulls((path, token, signal) => githubRequest(apiBase, "GET", path, token, undefined, signal));
  const path = join(serverDir, "reviews.json");
  const unreadable = () => new ReviewError({ reason: "unreadable" });
  const lock = yield* Semaphore.make(1);
  const changed = yield* SubscriptionRef.make(0);
  const bump = SubscriptionRef.update(changed, (count) => count + 1);

  const read = fs.readFileString(path).pipe(
    Effect.map(Option.some),
    Effect.catchTag("PlatformError", (error) => (error.reason._tag === "NotFound" ? Effect.succeed(Option.none<string>()) : Effect.fail(error))),
    Effect.flatMap((text) => (Option.isSome(text) ? decodeFile(text.value) : Effect.succeed(NONE))),
    Effect.mapError(unreadable),
  );
  const write = (file: SettingsFile) =>
    fs.makeDirectory(serverDir, { recursive: true, mode: 0o700 }).pipe(Effect.andThen(writeFileAtomic(fs, path, `${JSON.stringify(file, null, 2)}\n`)), Effect.mapError(unreadable));

  // A model the file names that reviews no longer offer reads as the default.
  const modelOf = (file: SettingsFile) => (file.model !== undefined && offersReviewModel(file.model) ? file.model : DEFAULT_REVIEW_MODEL);
  // A repository posts only while its reviews are on.
  const postOf = (file: SettingsFile) => (file.post ?? []).filter((repo) => file.repos.includes(repo));
  const rulesOf = (file: SettingsFile) => file.rules ?? DEFAULT_REVIEW_RULES;
  const limitsOf = (file: SettingsFile) => file.limits ?? DEFAULT_REVIEW_LIMITS;
  const settings = read.pipe(Effect.map((file) => ({ repos: file.repos, post: postOf(file), model: modelOf(file), account: file.account, rules: rulesOf(file), limits: limitsOf(file) })));

  // A pull request as clients get it: what decides a skip stays here, and only the reason goes out.
  const shown = (listed: ListedPull, rules: ReviewRules): PullRequest => {
    const { bot: _bot, fork: _fork, labels: _labels, ...pull } = listed;
    const skipped = skipOf(listed, rules);
    if (skipped !== null) return { ...pull, skipped };
    const skippedBy = ruleSkipOf(listed, rules);
    return skippedBy === null ? pull : { ...pull, skippedBy };
  };
  const withReview = (listed: ListedPull, rules: ReviewRules) => {
    const pull = shown(listed, rules);
    return store.list(pull.repo, pull.number).pipe(Effect.map(([newest]) => (newest === undefined ? pull : { ...pull, review: summaryOf(newest) })));
  };

  let looked: Looked | null = null;

  // The open pull requests on the repositories with reviews on, from the last look when it's fresh
  // and was of the same repositories. `fresh` asks GitHub whatever the last look's age: only the
  // server's own pass does, once a minute.
  const look = Effect.fn("Reviews.look")(function* (reviewed: ReadonlyArray<string>, token: string, fresh = false) {
    const now = yield* Clock.currentTimeMillis;
    const repos = reviewed.join(" ");
    if (!fresh && looked !== null && looked.repos === repos && now - looked.at < PULLS_FRESH_MS) return looked;
    const pulls: ListedPull[] = [];
    const partial: string[] = [];
    let problem: string | null = null;
    for (const repo of reviewed) {
      for (let page = 1; page <= PULL_PAGES; page += 1) {
        const reply = yield* Effect.promise(() => reader.get(`repos/${repo}/pulls?state=open&sort=updated&direction=desc&per_page=${PULLS_PAGE}&page=${page}`, token));
        const found = reply.kind === "ok" ? pullsOf(repo, reply.body) : null;
        if (found === null) problem ??= `Couldn't read the pull requests on ${repo}.`;
        else pulls.push(...found);
        if (found === null || (page === PULL_PAGES && found.length === PULLS_PAGE)) partial.push(repo);
        if (found === null || found.length < PULLS_PAGE) break;
      }
    }
    reader.prune();
    looked = { at: now, repos, pulls: pulls.toSorted((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)), problem, partial };
    yield* bump;
    return looked;
  });

  // Each repository's last read of its merges, its open pull requests in the last whole look, and
  // when one last left them.
  const mergedReads = new Map<string, { readonly at: number; readonly read: MergedRead }>();
  // Each repository's last read GitHub answered, which the view shows, so one that fails hides nothing.
  const answeredReads = new Map<string, { readonly at: number; readonly pulls: ReadonlyArray<MergedPull> }>();
  const openBefore = new Map<string, ReadonlySet<number>>();
  const leftAt = new Map<string, number>();

  // A pull request that left the open list is read merged in that pass, and again every 20 seconds
  // until a read a minute later, so ReviewStatus.ts never takes it for gone while GitHub catches up.
  // A partly read list can't show one leaving, but what it saw is added, for the next whole one.
  const lookMerged = Effect.fn("Reviews.lookMerged")(function* (reviewed: ReadonlyArray<string>, open: ReadonlyArray<ListedPull>, partial: ReadonlyArray<string>, token: string) {
    const now = yield* Clock.currentTimeMillis;
    for (const repo of [...mergedReads.keys(), ...openBefore.keys()]) if (!reviewed.includes(repo)) [mergedReads, answeredReads, openBefore, leftAt].forEach((each) => each.delete(repo));
    for (const repo of reviewed) {
      const numbers = new Set(open.filter((pull) => pull.repo === repo).map((pull) => pull.number));
      const before = openBefore.get(repo) ?? new Set<number>();
      if (partial.includes(repo)) openBefore.set(repo, before.union(numbers));
      else {
        if ([...before].some((number) => !numbers.has(number))) leftAt.set(repo, now);
        openBefore.set(repo, numbers);
      }
    }
    const reads: Array<MergedRead & { readonly repo: string }> = [];
    for (const repo of reviewed) {
      const last = mergedReads.get(repo);
      const left = leftAt.get(repo) ?? Number.NEGATIVE_INFINITY;
      const due = last === undefined || left > last.at || now - last.at >= MERGED_FRESH_MS || (now - last.at >= PULLS_FRESH_MS && (last.read.failed || last.at < left + MISSING_FOR_MS));
      const read = due ? yield* readMerged((path) => githubRequest(apiBase, "GET", path, token), repo, now - MERGED_LOOK_BACK_MS) : last.read;
      if (due) mergedReads.set(repo, { at: now, read });
      if (due && !read.failed) answeredReads.set(repo, { at: now, pulls: read.pulls });
      reads.push({ repo, ...read });
    }
    return { merged: reads.flatMap((read) => read.pulls), whole: reads.filter((read) => read.whole).map((read) => read.repo) };
  });

  // The merged rows, uncapped, reused for up to PULLS_FRESH_MS, so a review that ends can take that
  // long to change its row. One read at a time: clients asking together share it.
  let shownMerged: { readonly key: string; readonly at: number; readonly rows: ReadonlyArray<MergedPullRequest> } | null = null;
  const mergedLock = yield* Semaphore.make(1);
  const mergedNow = Effect.fn("Reviews.mergedOf")(function* (reviewed: ReadonlyArray<string>, open: Looked, file: SettingsFile) {
    const now = yield* Clock.currentTimeMillis;
    // Only repositories the open list is read for, so a session sees none it couldn't already.
    const reads = reviewed.flatMap((repo) => {
      const last = answeredReads.get(repo);
      return last === undefined ? [] : [{ repo, ...last }];
    });
    const key = JSON.stringify([reads.map(({ repo, at }) => [repo, at]), open.at, file.since ?? {}, rulesOf(file)]);
    if (shownMerged !== null && shownMerged.key === key && now - shownMerged.at < PULLS_FRESH_MS) return shownMerged.rows;
    // Without the kept reviews nothing can be said owed, so the rows are left out rather than shown none.
    const reviews = yield* store.all.pipe(Effect.option);
    if (Option.isNone(reviews)) return undefined;
    const rows = mergedShown(reads.flatMap(({ pulls }) => pulls), { reviews: reviews.value, since: file.since ?? {}, rules: rulesOf(file), now, open: new Set(open.pulls.map((pull) => `${pull.repo}#${pull.number}`)) });
    shownMerged = { key, at: now, rows };
    return rows;
  });
  const mergedOf = (reviewed: ReadonlyArray<string>, open: Looked, file: SettingsFile) => mergedLock.withPermits(1)(mergedNow(reviewed, open, file));

  const status = Effect.fn("Reviews.status")(function* (may: May) {
    const reached = yield* reach;
    const file = yield* read;
    const shared = { canConfigure: may.configure, canReview: may.review, model: modelOf(file), models: REVIEW_MODELS, rules: rulesOf(file), limits: limitsOf(file) };
    if (reached === null) return { app: null, repos: [], pulls: [], problem: null, checkedAt: null, ...shared };
    const on = new Set(file.repos);
    const posts = new Set(postOf(file));
    const reviewed = reached.repos.filter((repo) => on.has(repo));
    const seen = yield* look(reviewed, reached.token);
    const { pulls, problem, at } = seen;
    const checksOf = yield* checks.of(pulls, reached.token, at);
    const merged = yield* mergedOf(reviewed, seen, file);
    const unanswered = reviewed.find((repo) => mergedReads.get(repo)?.read.failed === true);
    return {
      app: reached.app,
      repos: reached.repos.map((repo) => ({ repo, review: on.has(repo), post: posts.has(repo) })),
      // Each pull request's review is read now, so a running review shows as it changes between looks at GitHub.
      pulls: yield* Effect.forEach(pulls, (listed) => withReview(listed, rulesOf(file)).pipe(Effect.map((pull) => ({ ...pull, checks: checksOf(pull) })))),
      problem: reached.problem ?? problem ?? (unanswered === undefined ? null : `Couldn't read what merged on ${unanswered} just now${answeredReads.has(unanswered) ? ", so those shown are from the read before" : ""}.`),
      checkedAt: new Date(at).toISOString(),
      ...(merged === undefined ? {} : { merged: cappedMerged(merged) }),
      ...shared,
    };
  });

  // A relay that mints admin sessions reaches no repository past the accounts the owner approved:
  // not to turn reviews on or off, post, or change what its reviewer remembers.
  const approvedAccounts = cloud.policy.pipe(Effect.map((policy) => policy.githubAccounts), Effect.mapError(unreadable));
  const approved = Effect.fn("Reviews.approved")(function* (repo: string, caller: Caller) {
    if (viaConnect(caller) && !inAccounts(yield* approvedAccounts, repo)) return yield* new ReviewError({ reason: "account_not_approved" });
  });

  const setRepo = Effect.fn("Reviews.setRepo")(function* (repo: string, review: boolean, may: May, caller: Caller) {
    yield* approved(repo, caller);
    const reached = yield* reach;
    if (reached === null) return yield* new ReviewError({ reason: "not_connected" });
    // Only a repository the App is installed on can be turned on. Any can be turned off. When
    // GitHub couldn't say where it's installed, that is the answer, not that it isn't there.
    if (review && !reached.repos.includes(repo)) return yield* new ReviewError({ reason: reached.problem === null ? "unknown_repo" : "github_unreachable" });
    yield* lock.withPermits(1)(
      Effect.gen(function* () {
        const file = yield* read;
        const others = file.repos.filter((each) => each !== repo);
        // Turning it on again starts the clock again; a repository already on keeps its own.
        const { [repo]: was, ...since } = file.since ?? {};
        const now = new Date(yield* Clock.currentTimeMillis).toISOString();
        // Turning reviews off turns posting off with them, so turning them on again posts nothing unasked.
        const post = review ? (file.post ?? []) : (file.post ?? []).filter((each) => each !== repo);
        yield* write({ ...file, repos: review ? [...others, repo].toSorted() : others, since: review ? { ...since, [repo]: file.repos.includes(repo) && was !== undefined ? was : now } : since, post });
      }),
    );
    yield* bump;
    return yield* status(may);
  });

  const setPost = Effect.fn("Reviews.setPost")(function* (repo: string, post: boolean, may: May, caller: Caller) {
    yield* approved(repo, caller);
    yield* lock.withPermits(1)(
      Effect.gen(function* () {
        const file = yield* read;
        if (post && !file.repos.includes(repo)) return yield* new ReviewError({ reason: "reviews_off" });
        const others = (file.post ?? []).filter((each) => each !== repo);
        yield* write({ ...file, post: post ? [...others, repo].toSorted() : others });
      }),
    );
    yield* bump;
    return yield* status(may);
  });

  const setAccount = (account: string) => lock.withPermits(1)(read.pipe(Effect.flatMap((file) => write({ ...file, account })))).pipe(Effect.andThen(bump));

  const setModel = Effect.fn("Reviews.setModel")(function* (model: string, may: May) {
    if (!offersReviewModel(model)) return yield* new ReviewError({ reason: "model_not_offered" });
    yield* lock.withPermits(1)(read.pipe(Effect.flatMap((file) => write({ ...file, model }))));
    yield* bump;
    return yield* status(may);
  });

  const setRules = Effect.fn("Reviews.setRules")(function* (rules: ReviewRules, may: May, caller: Caller) {
    const accounts = viaConnect(caller) ? yield* approvedAccounts : null;
    yield* lock.withPermits(1)(
      Effect.gen(function* () {
        const file = yield* read;
        // The repository is named: it has reviews on, so a session that may change rules already reads it.
        const outside = accounts === null ? undefined : file.repos.find((repo) => !inAccounts(accounts, repo));
        if (outside !== undefined) {
          return yield* new ReviewError({ reason: "rules_reach_unapproved", said: `Rules apply to every repository with reviews on, and reviews are on for ${outside}, whose account the machine's owner hasn't approved for Connect. Only the machine's owner can approve that account or turn reviews off for ${outside}.` });
        }
        yield* write({ ...file, rules });
      }),
    );
    yield* bump;
    return yield* status(may);
  });

  const setLimits = Effect.fn("Reviews.setLimits")(function* (limits: ReviewLimits, may: May) {
    yield* lock.withPermits(1)(read.pipe(Effect.flatMap((file) => write({ ...file, limits }))));
    yield* bump;
    return yield* status(may);
  });

  const open = Effect.gen(function* () {
    const reached = yield* reach;
    if (reached === null) return { pulls: [], whole: [], merged: [], mergedWhole: [], since: {}, rules: DEFAULT_REVIEW_RULES };
    // A repository turned on before this was kept counts as turned on now, so nothing already open is reviewed unasked.
    const file = yield* lock.withPermits(1)(
      Effect.gen(function* () {
        const kept = yield* read;
        const missing = kept.repos.filter((repo) => kept.since?.[repo] === undefined);
        if (missing.length === 0) return kept;
        const now = new Date(yield* Clock.currentTimeMillis).toISOString();
        const stamped = { ...kept, since: { ...kept.since, ...Object.fromEntries(missing.map((repo) => [repo, now])) } };
        yield* write(stamped);
        return stamped;
      }),
    );
    // With no repository on, GitHub isn't asked anything.
    if (file.repos.length === 0) return { pulls: [], whole: [], merged: [], mergedWhole: [], since: {}, rules: rulesOf(file) };
    const reviewed = reached.repos.filter((repo) => file.repos.includes(repo));
    const { pulls, partial } = yield* look(reviewed, reached.token, true);
    // The repositories every open pull request of was read.
    const whole = reviewed.filter((repo) => !partial.includes(repo));
    const merged = yield* lookMerged(reviewed, pulls, partial, reached.token);
    return { pulls, whole, merged: merged.merged, mergedWhole: merged.whole, since: file.since ?? {}, rules: rulesOf(file) };
  });

  const heads = Effect.gen(function* () {
    const reached = yield* reach;
    if (reached === null || reached.problem !== null) return null;
    const on = new Set((yield* read).repos);
    const reviewed = reached.repos.filter((repo) => on.has(repo));
    const { pulls, partial } = yield* look(reviewed, reached.token);
    // A repository whose list couldn't be read, or may have more open than were listed, isn't
    // counted, and leaves the others counted.
    return new Map(reviewed.filter((repo) => !partial.includes(repo)).map((repo) => [repo, pulls.filter((pull) => pull.repo === repo).map(({ number, author, headSha }) => ({ number, author, headSha }))] as const));
  });

  const recentPulls = Effect.fn("Reviews.recentPulls")(function* (caller: Caller) {
    return yield* askRecent(
      Effect.gen(function* () {
        const reached = yield* reach;
        if (reached === null) return yield* new ReviewError({ reason: "not_connected" });
        const on = new Set((yield* read).repos);
        if (!noneReviewed(reached.repos.map((repo) => ({ review: on.has(repo) })))) return { repos: [], token: reached.token };
        const accounts = viaConnect(caller) ? yield* approvedAccounts : null;
        return { repos: accounts === null ? reached.repos : reached.repos.filter((repo) => inAccounts(accounts, repo)), token: reached.token };
      }),
    );
  });

  const afterMerging = Effect.gen(function* () {
    const reached = yield* reach;
    if (reached === null) return { merged: null, kept: [] };
    const file = yield* read;
    const on = reached.repos.filter((repo) => file.repos.includes(repo));
    const kept = (yield* store.all).filter((review) => on.includes(review.repo));
    return { merged: (yield* mergedOf(on, yield* look(on, reached.token), file)) ?? null, kept };
  });

  const insights = Effect.fn("Reviews.insights")(function* (days: number) {
    return reviewInsights(yield* store.all, yield* Clock.currentTimeMillis, days);
  });

  return Reviews.of({ status, approved, setRepo, setPost, setModel, setAccount, setRules, setLimits, settings, recentPulls, insights, afterMerging, open, heads, changed: SubscriptionRef.changes(changed) });
});

export const layer = Layer.effect(Reviews, make);
