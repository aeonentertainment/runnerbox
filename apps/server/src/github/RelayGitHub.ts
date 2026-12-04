import { signJwt } from "@runnerbox/connect/jwt";
import { RelayError, type RelayClient, relayClient } from "@runnerbox/connect/relay";
import { environmentAudience, type GitHubPassProofPayload, type GitHubSubscribeProofPayload, RELAY_GITHUB_TYP, type RelayGitHubApp } from "@runnerbox/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as CloudLink from "../cloud/CloudLink.ts";
import * as EnvironmentIdentity from "../environment/EnvironmentIdentity.ts";
import { GitHubSignIn } from "./GitHubSignIn.ts";

// When the owner's GitHub token may go to the relay this machine is linked to, shared by event
// subscriptions (GitHubEventSubscriptions.ts) and bot passes (reviews/PostingCredential.ts), so
// both follow one set of rules. Only while the owner has let this link's relay check the machine's
// GitHub access (`relayChecksGitHubAccess`), only to the linked relay's own origin over HTTPS (plain
// HTTP only to loopback), following no redirect, and only once the relay's `/v1/config` offers the
// part asked for, for the App this server signs in through. That last check only keeps the token
// from an honest relay serving another App: any relay can claim any App. The relay's word on what
// it offers is read up to 16 KB and kept for 5 minutes, since a pass is asked for often.

const PROOF_SECONDS = 120;
const OFFER_KEPT_MS = 5 * 60_000;
const LOOPBACK = new Set(["127.0.0.1", "[::1]", "localhost"]);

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
export const loggable = (code: string) => (/^[a-z_]{1,40}$/.test(code) ? code : "unexpected_answer");
export const codeOf = (cause: unknown) => (cause instanceof RelayError ? cause.code : "relay_unreachable");

// A relay the token may go to now. `key` changes with the relay, the linked user or the GitHub account.
export type RelayTarget = { readonly linked: CloudLink.LinkState; readonly origin: string; readonly slug: string; readonly account: string; readonly key: string };
export type RelayPart = "events" | "pass";
export type Ready = { readonly kind: "ready"; readonly relay: RelayClient; readonly token: string } | { readonly kind: "not_offered" } | { readonly kind: "signed_out" };
type Proof = { readonly typ: "subscribe"; readonly topic: GitHubSubscribeProofPayload["topic"] } | { readonly typ: "pass"; readonly repository: string };

export class RelayGitHub extends Context.Service<
  RelayGitHub,
  {
    // The linked relay, when it may get the token: linked, with the owner's consent for this link,
    // at an origin it may go to, and signed in to GitHub through an App. Else null. Fails when the
    // link or the sign-in can't be read, which says nothing of what the owner chose.
    readonly target: Effect.Effect<RelayTarget | null, "unreadable">;
    // Asks the relay's `/v1/config` whether it offers `part` for this server's App, and only then
    // reads the owner's token. Fails with a short code when the relay can't be asked.
    readonly ready: (target: RelayTarget, part: RelayPart) => Effect.Effect<Ready, string>;
    // A proof for the relay, signed with the environment's key, 2 minutes, with a fresh `jti`.
    readonly prove: (target: RelayTarget, proof: Proof) => Effect.Effect<string, string>;
  }
>()("runnerbox/server/github/RelayGitHub") {}

const make = Effect.gen(function* () {
  const cloud = yield* CloudLink.CloudLink;
  const signIn = yield* GitHubSignIn;
  const { descriptor, key } = yield* EnvironmentIdentity.EnvironmentIdentity;
  const { app } = signIn;

  const target = Effect.gen(function* () {
    if (app === null) return null;
    const linked = yield* cloud.state.pipe(Effect.mapError(() => "unreadable" as const));
    const origin = linked === null ? null : relayOrigin(linked.relayUrl);
    if (linked === null || origin === null || linked.relayChecksGitHubAccess !== true) return null;
    const { account } = yield* signIn.status.pipe(Effect.mapError(() => "unreadable" as const));
    if (account === null) return null;
    return { linked, origin, slug: app.slug, account, key: JSON.stringify([origin, linked.relayIssuer, linked.cloudUserId, account]) } satisfies RelayTarget;
  });

  // What each origin last said it offers, and when.
  const offers = new Map<string, { readonly app: RelayGitHubApp | undefined; readonly at: number }>();
  const offerOf = (relay: RelayClient, origin: string) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const kept = offers.get(origin);
      if (kept !== undefined && now - kept.at < OFFER_KEPT_MS) return kept.app;
      const { githubApp } = yield* Effect.tryPromise({ try: (signal) => relay.githubApp(signal), catch: codeOf });
      offers.set(origin, { app: githubApp, at: now });
      return githubApp;
    });

  // The relay's word never changes the sign-in: the sign-in renews a token only on GitHub's own say.
  const ready = (want: RelayTarget, part: RelayPart) =>
    Effect.gen(function* () {
      const relay = relayClient(want.origin);
      const offered = yield* offerOf(relay, want.origin);
      if (offered === undefined || offered.slug !== want.slug || !offered[part]) return { kind: "not_offered" } satisfies Ready;
      const token = yield* signIn.token.pipe(Effect.mapError((error) => error.reason));
      if (token === null) return { kind: "signed_out" } satisfies Ready;
      return { kind: "ready", relay, token } satisfies Ready;
    });

  const prove = Effect.fnUntraced(function* (want: RelayTarget, proof: Proof) {
    const now = Math.floor((yield* Clock.currentTimeMillis) / 1000);
    const claims = {
      iss: environmentAudience(descriptor.environmentId),
      aud: want.linked.relayIssuer,
      sub: descriptor.environmentId,
      jti: crypto.randomUUID(),
      iat: now,
      exp: now + PROOF_SECONDS,
      cloudUserId: want.linked.cloudUserId,
      environmentId: descriptor.environmentId,
    };
    const payload: GitHubSubscribeProofPayload | GitHubPassProofPayload = proof.typ === "subscribe" ? { ...claims, topic: proof.topic } : { ...claims, repository: proof.repository };
    return yield* Effect.tryPromise({ try: () => signJwt({ privateKey: key.privateKey, typ: RELAY_GITHUB_TYP[proof.typ], payload }), catch: () => "key_unusable" });
  });

  return RelayGitHub.of({ target, ready, prove });
});

export const layer = Layer.effect(RelayGitHub, make);
