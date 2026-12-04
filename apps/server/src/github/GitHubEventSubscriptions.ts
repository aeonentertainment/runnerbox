import { GitHubRepositoryName, type GitHubSubscriptionTopic, MAX_SUBSCRIBED_REPOSITORIES } from "@runnerbox/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Reviews from "../reviews/Reviews.ts";
import * as PoolScopes from "../runners/PoolScopes.ts";
import { QueueConfig } from "../runners/QueueConfig.ts";
import { githubRequest } from "./githubRequest.ts";
import * as RelayGitHub from "./RelayGitHub.ts";

// Keeps this environment subscribed, at the relay it's linked to, to the GitHub App's events that
// let it act before its next poll: pull request events for the repositories with reviews on
// (ReviewWatch.ts), and runner events for the installations on the accounts its runner pools serve
// (PoolScopes.ts, RunnerQueueEvents.ts). Subscribing sends the owner's GitHub token to the relay,
// so it happens only as RelayGitHub.ts allows, once the relay offers events for the App this server
// signs in through. Which installation an account is comes from GitHub, asked with the same token,
// and the relay checks the user is its admin in each request. The relay keeps a subscription 24
// hours; it's renewed with half of that left, and made again once the repositories, the accounts,
// the link or the GitHub account change. Without consent, sign-in or link, nothing is sent.

const HOUR_MS = 60 * 60_000;
const RENEW_LEFT_MS = 12 * HOUR_MS;
// After a refusal or no answer, the wait doubles from a minute up to six hours. A relay that
// doesn't offer the App is asked again after the longest wait.
const FIRST_RETRY_MS = 60_000;
const LONGEST_WAIT_MS = 6 * HOUR_MS;
// The relay takes 10 subscriptions a minute from a machine, one of them for pull requests.
const MAX_INSTALLATIONS = 9;
// Answers that refuse one installation for good, until something changes on GitHub. The rest
// still subscribe, and it's asked again at the next renewal rather than sooner.
const REFUSES_INSTALLATION = new Set(["not_admin", "app_missing_permission", "installation_not_found", "too_many_installations"]);
const isRepositoryName = Schema.is(GitHubRepositoryName);
const isAccountName = (name: string) => /^[a-z0-9-]{1,39}$/.test(name);
// GitHub lists installations 100 a page. Past 5 pages an account's installation isn't found, so
// its pool waits for the poll as before.
const INSTALLATIONS_PER_PAGE = 100;
const INSTALLATION_PAGES = 5;
const decodeInstallations = Schema.decodeUnknownOption(Schema.Struct({ installations: Schema.Array(Schema.Struct({ id: Schema.Int, account: Schema.NullOr(Schema.Struct({ login: Schema.String })) })) }));

type Outcome = { readonly kind: "subscribed"; readonly renewAt: number } | { readonly kind: "not_offered" } | { readonly kind: "signed_out" } | { readonly kind: "failed"; readonly code: string };
const failed = (code: string): Outcome => ({ kind: "failed", code });

export class GitHubEventSubscriptions extends Context.Service<
  GitHubEventSubscriptions,
  {
    // Subscribes or renews now if anything calls for it, as the minute's check does.
    readonly check: Effect.Effect<void>;
    // Whether the relay last said this machine gets the repository's pull request events, and that
    // hasn't run out. Names compare as GitHub does, ignoring case.
    readonly coversRepository: (repository: string) => Effect.Effect<boolean>;
    // The same for an installation's runner events.
    readonly coversInstallation: (installationId: number) => Effect.Effect<boolean>;
  }
>()("runnerbox/server/github/GitHubEventSubscriptions") {}

const make = Effect.gen(function* () {
  const relayGitHub = yield* RelayGitHub.RelayGitHub;
  const reviews = yield* Reviews.Reviews;
  const pools = yield* PoolScopes.PoolScopes;
  const { apiBase } = yield* QueueConfig;
  // One pass at a time, whether the minute's or a caller's.
  const passing = yield* Semaphore.make(1);
  let held: { readonly key: string; readonly nextAt: number; readonly failures: number } | null = null;
  // When each subscription the relay took runs out: repositories by lowercased name, installations by ID.
  let repositoriesUntil = new Map<string, number>();
  let installationsUntil = new Map<number, number>();

  // What should be subscribed now, or null for nothing. `key` changes with anything that calls
  // for subscribing again before the renewal is due.
  const wanted = Effect.gen(function* () {
    const target = yield* relayGitHub.target.pipe(Effect.orElseSucceed(() => null));
    if (target === null) return null;
    const repos = yield* reviews.settings.pipe(
      Effect.map((settings) => settings.repos),
      Effect.orElseSucceed((): ReadonlyArray<string> => []),
    );
    // The relay takes 20; past that, the rest are polled as before.
    const repositories = [...new Set(repos.filter(isRepositoryName))].toSorted().slice(0, MAX_SUBSCRIBED_REPOSITORIES);
    const accounts = (yield* pools.accounts).filter(isAccountName).toSorted().slice(0, MAX_INSTALLATIONS);
    if (repositories.length === 0 && accounts.length === 0) return null;
    return { target, repositories, accounts, key: JSON.stringify([target.key, repositories, accounts]) };
  });
  type Wanted = NonNullable<Effect.Success<typeof wanted>>;

  // The installation on each account the signed-in user can see, from GitHub with their token.
  const installationsOf = (accounts: ReadonlyArray<string>, token: string) =>
    Effect.gen(function* () {
      const found: number[] = [];
      for (let page = 1; page <= INSTALLATION_PAGES; page += 1) {
        const reply = yield* Effect.promise(() => githubRequest(apiBase, "GET", `user/installations?per_page=${INSTALLATIONS_PER_PAGE}&page=${page}`, token));
        const listed = reply.kind === "ok" ? decodeInstallations(reply.body) : null;
        if (listed === null || listed._tag === "None") return yield* Effect.fail("installations_unreadable");
        const { installations } = listed.value;
        found.push(...installations.filter(({ account }) => account !== null && accounts.includes(account.login.toLowerCase())).map(({ id }) => id));
        if (installations.length < INSTALLATIONS_PER_PAGE) break;
      }
      return found;
    });

  // Every topic in turn. A token the relay calls invalid is a failed subscription like any other.
  const subscribe = (want: Wanted) =>
    Effect.gen(function* () {
      const ready = yield* relayGitHub.ready(want.target, "events");
      if (ready.kind !== "ready") return ready satisfies Outcome;
      const ask = (topic: GitHubSubscriptionTopic) =>
        relayGitHub.prove(want.target, { typ: "subscribe", topic }).pipe(Effect.flatMap((proof) => Effect.tryPromise({ try: (signal) => ready.relay.githubSubscribe(proof, ready.token, signal), catch: RelayGitHub.codeOf })));
      const ends: number[] = [];
      if (want.repositories.length > 0) {
        const answer = yield* ask({ _tag: "pullRequests", repositories: want.repositories });
        if (answer._tag !== "pullRequests") return failed("unexpected_answer");
        repositoriesUntil = new Map(answer.subscribed.map((each) => [each.repository.toLowerCase(), Date.parse(each.expiresAt)] as const).filter(([, until]) => Number.isFinite(until)));
        ends.push(...repositoriesUntil.values());
      }
      const ids = want.accounts.length === 0 ? [] : yield* installationsOf(want.accounts, ready.token);
      // Installations no pool's account has any more stop counting.
      installationsUntil = new Map([...installationsUntil].filter(([id]) => ids.includes(id)));
      // Each counts as soon as the relay takes it, so a pass that fails partway keeps the ones it made.
      for (const installationId of ids) {
        const answer = yield* ask({ _tag: "runners", installationId }).pipe(Effect.catchIf((code) => REFUSES_INSTALLATION.has(code), () => Effect.succeed(null)));
        if (answer !== null && answer._tag !== "runners") return failed("unexpected_answer");
        const until = answer === null ? Number.NaN : Date.parse(answer.expiresAt);
        if (Number.isFinite(until)) {
          installationsUntil.set(installationId, until);
          ends.push(until);
        } else installationsUntil.delete(installationId);
      }
      // Nothing subscribed, as when everything was refused, is asked again at the same pace.
      const now = yield* Clock.currentTimeMillis;
      return { kind: "subscribed", renewAt: ends.length === 0 ? now + RENEW_LEFT_MS : Math.min(...ends) - RENEW_LEFT_MS } satisfies Outcome;
    }).pipe(
      Effect.timeout("30 seconds"),
      Effect.catch((error) => Effect.succeed(failed(typeof error === "string" ? error : "relay_unreachable"))),
    );

  const report = (outcome: Outcome) =>
    outcome.kind === "failed"
      ? Effect.logWarning(`GitHub events: the relay didn't take the subscription (${RelayGitHub.loggable(outcome.code)}).`)
      : outcome.kind === "signed_out"
        ? Effect.logWarning("GitHub events: the GitHub sign-in ended before the subscription was sent.")
        : Effect.void;

  const pass = Effect.gen(function* () {
    const want = yield* wanted;
    if (want === null) {
      held = null;
      repositoriesUntil = new Map();
      installationsUntil = new Map();
      return;
    }
    const now = yield* Clock.currentTimeMillis;
    if (held !== null && held.key === want.key && now < held.nextAt) return;
    // What's no longer wanted stops counting at once, whatever the relay still holds. Which
    // installations are still wanted is known only once GitHub is asked, in the pass below.
    if (held?.key !== want.key) {
      repositoriesUntil = new Map([...repositoriesUntil].filter(([name]) => want.repositories.some((repository) => repository.toLowerCase() === name)));
      installationsUntil = new Map();
    }
    const failures = held?.key === want.key ? held.failures : 0;
    const outcome = yield* subscribe(want);
    const after = yield* Clock.currentTimeMillis;
    yield* report(outcome);
    held =
      outcome.kind === "subscribed"
        ? { key: want.key, nextAt: Math.max(outcome.renewAt, after + FIRST_RETRY_MS), failures: 0 }
        : outcome.kind === "not_offered"
          ? { key: want.key, nextAt: after + LONGEST_WAIT_MS, failures: 0 }
          : { key: want.key, nextAt: after + Math.min(FIRST_RETRY_MS * 2 ** failures, LONGEST_WAIT_MS), failures: failures + 1 };
  });
  const check = passing.withPermits(1)(pass);

  const covers = <K>(until: () => ReadonlyMap<K, number>, key: K) => Clock.currentTimeMillis.pipe(Effect.map((now) => (until().get(key) ?? 0) > now));
  const coversRepository = (repository: string) => covers(() => repositoriesUntil, repository.toLowerCase());
  const coversInstallation = (installationId: number) => covers(() => installationsUntil, installationId);

  yield* Effect.forkScoped(Effect.forever(check.pipe(Effect.andThen(Effect.sleep("1 minute")))));
  return GitHubEventSubscriptions.of({ check, coversRepository, coversInstallation });
});

export const layer = Layer.effect(GitHubEventSubscriptions, make);
