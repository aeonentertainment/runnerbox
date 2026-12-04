import { boundedLifetime, verifyJwt } from "@runnerbox/connect/jwt";
import { environmentAudience, type GitHubEvent, GitHubEventPayload, GitHubRepositoryName, RELAY_GITHUB_TYP } from "@runnerbox/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as CloudLink from "../cloud/CloudLink.ts";
import * as EnvironmentIdentity from "../environment/EnvironmentIdentity.ts";
import * as GitHubEventSubscriptions from "./GitHubEventSubscriptions.ts";

// The GitHub App's events the linked relay forwards here, for whatever in the server would rather
// not wait for its next poll. Each comes as a JWT signed by the relay this environment linked to;
// one that fails a check is refused. Only events this machine is subscribed to are published: pull
// request events for its repositories, runner events for its installations. Nothing of an event is
// kept but its ID, in memory.
// A listener hears events from when it starts listening. One that falls behind loses the oldest,
// and with no listener an event is dropped: polling finds whatever it said, a little later.

export class GitHubEventRejected extends Schema.TaggedError<GitHubEventRejected>()("GitHubEventRejected", {}) {}
export class GitHubEventReplayed extends Schema.TaggedError<GitHubEventReplayed>()("GitHubEventReplayed", {}) {}

// The relay gives each event 60 seconds.
const LIFETIME_SECONDS = 60;
// What a listener that falls behind may still catch up on.
const BUFFERED = 256;
// Event IDs held until their event expires. Past this many, the oldest go first: far more than
// the relay's own limits let through in a minute, and a replay of one only causes a second look.
const REMEMBERED = 10_000;
const decodePayload = Schema.decodeUnknownEffect(GitHubEventPayload);
const isRepositoryName = Schema.is(GitHubRepositoryName);

export class GitHubEvents extends Context.Service<
  GitHubEvents,
  {
    // Checks one event as the relay sent it, then publishes it if this machine asked for it.
    readonly receive: (token: string) => Effect.Effect<void, CloudLink.CloudLinkError | CloudLink.NotLinked | GitHubEventRejected | GitHubEventReplayed>;
    readonly events: Stream.Stream<GitHubEvent>;
  }
>()("runnerbox/server/github/GitHubEvents") {}

const make = Effect.gen(function* () {
  const cloud = yield* CloudLink.CloudLink;
  const subscriptions = yield* GitHubEventSubscriptions.GitHubEventSubscriptions;
  const { descriptor } = yield* EnvironmentIdentity.EnvironmentIdentity;
  const audience = environmentAudience(descriptor.environmentId);
  // Sliding, so publishing never waits on a listener and holds at most BUFFERED events.
  const published = yield* PubSub.sliding<GitHubEvent>(BUFFERED);
  // Each seen ID with when its event expires, oldest first. A restart forgets them, which lets a
  // captured event through once more: harmless, since an event only prompts a look.
  const seen = new Map<string, number>();

  // True the first time `jti` comes, until `expiresAt`.
  const firstSighting = (jti: string, expiresAt: number, now: number) => {
    for (const [id, ends] of seen) if (ends <= now) seen.delete(id);
    if (seen.has(jti)) return false;
    if (seen.size >= REMEMBERED) seen.delete(seen.keys().next().value ?? "");
    seen.set(jti, expiresAt);
    return true;
  };

  const receive = Effect.fn("GitHubEvents.receive")(function* (token: string) {
    const linked = yield* cloud.state;
    if (linked === null) return yield* new CloudLink.NotLinked();
    const now = yield* Clock.currentTimeMillis;
    const payload = yield* Effect.tryPromise(() =>
      verifyJwt({ publicKey: linked.relayPublicKey, token, typ: RELAY_GITHUB_TYP.event, issuer: linked.relayIssuer, audience, now, maxAgeSeconds: LIFETIME_SECONDS }),
    ).pipe(
      Effect.flatMap(decodePayload),
      Effect.mapError(() => new GitHubEventRejected()),
    );
    const { event } = payload;
    if (payload.environmentId !== descriptor.environmentId || payload.sub !== linked.cloudUserId || !boundedLifetime(payload, now, LIFETIME_SECONDS) || !isRepositoryName(event.repository)) {
      return yield* new GitHubEventRejected();
    }
    // Past `exp` the lifetime check refuses it anyway, so its ID is kept until then.
    if (!firstSighting(payload.jti, payload.exp * 1000, now)) return yield* new GitHubEventReplayed();
    const asked = event._tag === "pullRequest" ? yield* subscriptions.coversRepository(event.repository) : yield* subscriptions.coversInstallation(event.installationId);
    if (asked) yield* PubSub.publish(published, event);
  });

  return GitHubEvents.of({ receive, events: Stream.fromPubSub(published) });
});

export const layer = Layer.effect(GitHubEvents, make);
