import { signJwt } from "@runnerbox/connect/jwt";
import { RelayError, relayClient } from "@runnerbox/connect/relay";
import { environmentAudience, GitHubRepositoryName, type GitHubSubscribeProofPayload, MAX_SUBSCRIBED_REPOSITORIES, RELAY_GITHUB_TYP } from "@runnerbox/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as CloudLink from "../cloud/CloudLink.ts";
import * as EnvironmentIdentity from "../environment/EnvironmentIdentity.ts";
import * as Reviews from "../reviews/Reviews.ts";
import { GitHubSignIn } from "./GitHubSignIn.ts";

// Keeps this environment subscribed, at the relay it's linked to, to the GitHub App's pull request
// events for the repositories with reviews on, so GitHubEvents hears of a change before the next
// poll. Subscribing sends the owner's GitHub token, which the relay checks push access with and
// drops, so it goes only to a relay that offers events for the App this server signs in through,
// over HTTPS to the linked relay's own origin, following no redirect.
// The relay keeps a subscription 24 hours. It's renewed with half of that left, and made again
// once the repositories, the link or the account change. Signed out or unlinked, nothing is sent
// and the relay's copy lapses.
// Runner events aren't asked for: nothing here knows which installations' runners this server
// registers, since `up` names an org only with each request.

export const CHECK_EVERY = "1 minute";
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

type Outcome = { readonly kind: "subscribed"; readonly renewAt: number } | { readonly kind: "not_offered" } | { readonly kind: "failed"; readonly code: string };
const failed = (code: string): Outcome => ({ kind: "failed", code });
const codeOf = (cause: unknown) => (cause instanceof RelayError ? cause.code : "relay_unreachable");

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const cloud = yield* CloudLink.CloudLink;
    const signIn = yield* GitHubSignIn;
    const reviews = yield* Reviews.Reviews;
    const { descriptor, key } = yield* EnvironmentIdentity.EnvironmentIdentity;
    const { app } = signIn;
    if (app === null) return;

    // What should be subscribed now, or null for nothing. `key` changes with anything that calls
    // for subscribing again before the renewal is due.
    const wanted = Effect.gen(function* () {
      const linked = yield* cloud.state.pipe(Effect.orElseSucceed(() => null));
      const origin = linked === null ? null : relayOrigin(linked.relayUrl);
      if (linked === null || origin === null) return null;
      const { account } = yield* signIn.status.pipe(Effect.orElseSucceed(() => ({ account: null })));
      if (account === null) return null;
      const repos = yield* reviews.settings.pipe(
        Effect.map((settings) => settings.repos),
        Effect.orElseSucceed((): ReadonlyArray<string> => []),
      );
      // The relay takes 20; past that, the rest are polled as before.
      const repositories = [...new Set(repos.filter(isRepositoryName))].toSorted().slice(0, MAX_SUBSCRIBED_REPOSITORIES);
      if (repositories.length === 0) return null;
      return { linked, origin, repositories, key: JSON.stringify([origin, linked.relayIssuer, linked.cloudUserId, account, repositories]) };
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

    const subscribe = (want: Wanted) =>
      Effect.gen(function* () {
        const relay = relayClient(want.origin);
        // The token goes nowhere until the relay says it serves events for this very App.
        const offered = (yield* Effect.tryPromise({ try: (signal) => relay.githubApp(signal), catch: codeOf })).githubApp;
        if (offered === undefined || offered.slug !== app.slug || !offered.events) return { kind: "not_offered" } satisfies Outcome;
        const token = yield* signIn.token.pipe(Effect.mapError((error) => error.reason));
        if (token === null) return failed("signed_out");
        const proof = yield* prove(want);
        const answer = yield* Effect.tryPromise({ try: (signal) => relay.githubSubscribe(proof, token, signal), catch: codeOf }).pipe(
          // GitHub turned the token down, so the next one asked for is renewed first.
          Effect.tapError((code) => (code === "github_token_invalid" ? signIn.refused(token) : Effect.void)),
        );
        if (answer._tag !== "pullRequests") return failed("invalid_response");
        const now = yield* Clock.currentTimeMillis;
        const ends = answer.subscribed.map((each) => Date.parse(each.expiresAt)).filter(Number.isFinite);
        // Nothing subscribed, as when every repository was refused, is asked again at the same pace.
        return { kind: "subscribed", renewAt: ends.length === 0 ? now + RENEW_LEFT_MS : Math.min(...ends) - RENEW_LEFT_MS } satisfies Outcome;
      }).pipe(
        Effect.timeout("30 seconds"),
        Effect.catch((error) => Effect.succeed(failed(typeof error === "string" ? error : "relay_unreachable"))),
      );

    let held: { readonly key: string; readonly nextAt: number; readonly failures: number } | null = null;
    const pass = Effect.gen(function* () {
      const want = yield* wanted;
      if (want === null) {
        held = null;
        return;
      }
      const now = yield* Clock.currentTimeMillis;
      if (held !== null && held.key === want.key && now < held.nextAt) return;
      const failures = held?.key === want.key ? held.failures : 0;
      const outcome = yield* subscribe(want);
      const after = yield* Clock.currentTimeMillis;
      if (outcome.kind === "failed") yield* Effect.logWarning(`GitHub events: the relay didn't take the subscription (${outcome.code}).`);
      held =
        outcome.kind === "subscribed"
          ? { key: want.key, nextAt: Math.max(outcome.renewAt, after + FIRST_RETRY_MS), failures: 0 }
          : outcome.kind === "not_offered"
            ? { key: want.key, nextAt: after + LONGEST_WAIT_MS, failures: 0 }
            : { key: want.key, nextAt: after + Math.min(FIRST_RETRY_MS * 2 ** failures, LONGEST_WAIT_MS), failures: failures + 1 };
    });

    yield* Effect.forkScoped(Effect.forever(pass.pipe(Effect.andThen(Effect.sleep(CHECK_EVERY)))));
  }),
);
