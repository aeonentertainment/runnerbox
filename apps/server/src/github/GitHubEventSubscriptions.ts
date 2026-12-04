import { signJwt } from "@runnerbox/connect/jwt";
import { RelayError, relayClient } from "@runnerbox/connect/relay";
import { environmentAudience, GitHubRepositoryName, type GitHubSubscribeProofPayload, MAX_SUBSCRIBED_REPOSITORIES, RELAY_GITHUB_TYP } from "@runnerbox/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as CloudLink from "../cloud/CloudLink.ts";
import * as EnvironmentIdentity from "../environment/EnvironmentIdentity.ts";
import * as Reviews from "../reviews/Reviews.ts";
import { GitHubSignIn } from "./GitHubSignIn.ts";

// Keeps this environment subscribed, at the relay it's linked to, to the GitHub App's pull request
// events for the repositories with reviews on, so GitHubEvents hears of a change before the next
// poll. Subscribing sends the owner's GitHub token to the relay, so it happens only while the owner
// has let this link's relay check the machine's GitHub access (`relayChecksGitHubAccess`), and the
// relay offers events for the App this server signs in through. That last check only keeps the
// token from an honest relay serving another App: any relay can claim any App.
// The token goes over HTTPS to the linked relay's own origin, following no redirect. The relay
// keeps a subscription 24 hours; it's renewed with half of that left, and made again once the
// repositories, the link or the account change. Without consent, sign-in or link, nothing is sent.
// Runner events aren't asked for: nothing here knows which installations' runners this server
// registers, since `up` names an org only with each request.

const HOUR_MS = 60 * 60_000;
const RENEW_LEFT_MS = 12 * HOUR_MS;
// After a refusal or no answer, the wait doubles from a minute up to six hours. A relay that
// doesn't offer the App is asked again after the longest wait.
const FIRST_RETRY_MS = 60_000;
const LONGEST_WAIT_MS = 6 * HOUR_MS;
const PROOF_SECONDS = 120;
const LOOPBACK = new Set(["127.0.0.1", "[::1]", "localhost"]);
const isRepositoryName = Schema.is(GitHubRepositoryName);

// The linked relay's origin, if the token may go there: HTTPS, or plain HTTP to this machine,
// which a local relay uses.
export function relayOrigin(relayUrl: string) {
  try {
    const url = new URL(relayUrl);
    if (url.username !== "" || url.password !== "") return null;
    return url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK.has(url.hostname)) ? url.origin : null;
  } catch {
    return null;
  }
}

// What the relay or a step before it answered, for the log: its own code only when it's one of
// the short codes the relay uses, so nothing it says reaches the log as given.
const loggable = (code: string) => (/^[a-z_]{1,40}$/.test(code) ? code : "unexpected_answer");

type Subscribed = ReadonlyMap<string, number>;
type Outcome =
  | { readonly kind: "subscribed"; readonly renewAt: number; readonly repositories: Subscribed }
  | { readonly kind: "not_offered" }
  | { readonly kind: "signed_out" }
  | { readonly kind: "failed"; readonly code: string };
const failed = (code: string): Outcome => ({ kind: "failed", code });
const codeOf = (cause: unknown) => (cause instanceof RelayError ? cause.code : "relay_unreachable");

export class GitHubEventSubscriptions extends Context.Service<
  GitHubEventSubscriptions,
  {
    // Subscribes or renews now if anything calls for it, as the minute's check does.
    readonly check: Effect.Effect<void>;
    // Whether the relay last said this machine gets the repository's pull request events, and that
    // hasn't run out. Names compare as GitHub does, ignoring case.
    readonly coversRepository: (repository: string) => Effect.Effect<boolean>;
  }
>()("runnerbox/server/github/GitHubEventSubscriptions") {}

const make = Effect.gen(function* () {
  const cloud = yield* CloudLink.CloudLink;
  const signIn = yield* GitHubSignIn;
  const reviews = yield* Reviews.Reviews;
  const { descriptor, key } = yield* EnvironmentIdentity.EnvironmentIdentity;
  const { app } = signIn;
  // One pass at a time, whether the minute's or a caller's.
  const passing = yield* Semaphore.make(1);
  let held: { readonly key: string; readonly nextAt: number; readonly failures: number } | null = null;
  let subscribed: Subscribed = new Map();

  // What should be subscribed now, or null for nothing. `key` changes with anything that calls
  // for subscribing again before the renewal is due.
  const wanted = Effect.gen(function* () {
    if (app === null) return null;
    const linked = yield* cloud.state.pipe(Effect.orElseSucceed(() => null));
    const origin = linked === null ? null : relayOrigin(linked.relayUrl);
    if (linked === null || origin === null || linked.relayChecksGitHubAccess !== true) return null;
    const { account } = yield* signIn.status.pipe(Effect.orElseSucceed(() => ({ account: null })));
    if (account === null) return null;
    const repos = yield* reviews.settings.pipe(
      Effect.map((settings) => settings.repos),
      Effect.orElseSucceed((): ReadonlyArray<string> => []),
    );
    // The relay takes 20; past that, the rest are polled as before.
    const repositories = [...new Set(repos.filter(isRepositoryName))].toSorted().slice(0, MAX_SUBSCRIBED_REPOSITORIES);
    if (repositories.length === 0) return null;
    return { linked, origin, slug: app.slug, repositories, key: JSON.stringify([origin, linked.relayIssuer, linked.cloudUserId, account, repositories]) };
  });
  type Wanted = NonNullable<Effect.Success<typeof wanted>>;

  const prove = Effect.fnUntraced(function* (want: Wanted) {
    const now = Math.floor((yield* Clock.currentTimeMillis) / 1000);
    const payload: GitHubSubscribeProofPayload = {
      iss: environmentAudience(descriptor.environmentId),
      aud: want.linked.relayIssuer,
      sub: descriptor.environmentId,
      jti: crypto.randomUUID(),
      iat: now,
      exp: now + PROOF_SECONDS,
      cloudUserId: want.linked.cloudUserId,
      environmentId: descriptor.environmentId,
      topic: { _tag: "pullRequests", repositories: want.repositories },
    };
    return yield* Effect.tryPromise({ try: () => signJwt({ privateKey: key.privateKey, typ: RELAY_GITHUB_TYP.subscribe, payload }), catch: () => "key_unusable" });
  });

  // The relay's word never changes the sign-in: a token it calls invalid is a failed subscription
  // like any other, and the sign-in renews a token only on GitHub's own say.
  const subscribe = (want: Wanted) =>
    Effect.gen(function* () {
      const relay = relayClient(want.origin);
      const offered = (yield* Effect.tryPromise({ try: (signal) => relay.githubApp(signal), catch: codeOf })).githubApp;
      if (offered === undefined || offered.slug !== want.slug || !offered.events) return { kind: "not_offered" } satisfies Outcome;
      const token = yield* signIn.token.pipe(Effect.mapError((error) => error.reason));
      if (token === null) return { kind: "signed_out" } satisfies Outcome;
      const proof = yield* prove(want);
      const answer = yield* Effect.tryPromise({ try: (signal) => relay.githubSubscribe(proof, token, signal), catch: codeOf });
      if (answer._tag !== "pullRequests") return failed("unexpected_answer");
      const now = yield* Clock.currentTimeMillis;
      const repositories = new Map(answer.subscribed.map((each) => [each.repository.toLowerCase(), Date.parse(each.expiresAt)] as const).filter(([, ends]) => Number.isFinite(ends)));
      // Nothing subscribed, as when every repository was refused, is asked again at the same pace.
      const renewAt = repositories.size === 0 ? now + RENEW_LEFT_MS : Math.min(...repositories.values()) - RENEW_LEFT_MS;
      return { kind: "subscribed", renewAt, repositories } satisfies Outcome;
    }).pipe(
      Effect.timeout("30 seconds"),
      Effect.catch((error) => Effect.succeed(failed(typeof error === "string" ? error : "relay_unreachable"))),
    );

  const report = (outcome: Outcome) =>
    outcome.kind === "failed"
      ? Effect.logWarning(`GitHub events: the relay didn't take the subscription (${loggable(outcome.code)}).`)
      : outcome.kind === "signed_out"
        ? Effect.logWarning("GitHub events: the GitHub sign-in ended before the subscription was sent.")
        : Effect.void;

  const pass = Effect.gen(function* () {
    const want = yield* wanted;
    if (want === null) {
      held = null;
      subscribed = new Map();
      return;
    }
    const now = yield* Clock.currentTimeMillis;
    if (held !== null && held.key === want.key && now < held.nextAt) return;
    // Repositories no longer wanted stop counting at once, whatever the relay still holds.
    if (held?.key !== want.key) subscribed = new Map([...subscribed].filter(([name]) => want.repositories.some((repository) => repository.toLowerCase() === name)));
    const failures = held?.key === want.key ? held.failures : 0;
    const outcome = yield* subscribe(want);
    const after = yield* Clock.currentTimeMillis;
    yield* report(outcome);
    if (outcome.kind === "subscribed") subscribed = outcome.repositories;
    held =
      outcome.kind === "subscribed"
        ? { key: want.key, nextAt: Math.max(outcome.renewAt, after + FIRST_RETRY_MS), failures: 0 }
        : outcome.kind === "not_offered"
          ? { key: want.key, nextAt: after + LONGEST_WAIT_MS, failures: 0 }
          : { key: want.key, nextAt: after + Math.min(FIRST_RETRY_MS * 2 ** failures, LONGEST_WAIT_MS), failures: failures + 1 };
  });
  const check = passing.withPermits(1)(pass);

  const coversRepository = (repository: string) =>
    Clock.currentTimeMillis.pipe(Effect.map((now) => (subscribed.get(repository.toLowerCase()) ?? 0) > now));

  yield* Effect.forkScoped(Effect.forever(check.pipe(Effect.andThen(Effect.sleep("1 minute")))));
  return GitHubEventSubscriptions.of({ check, coversRepository });
});

export const layer = Layer.effect(GitHubEventSubscriptions, make);
