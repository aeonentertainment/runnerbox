import { boundedLifetime, verifyJwt } from "@runnerbox/connect/jwt";
import { environmentAudience, type GitHubEvent, GitHubEventPayload, RELAY_GITHUB_TYP } from "@runnerbox/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as AuthStore from "../auth/AuthStore.ts";
import * as CloudLink from "../cloud/CloudLink.ts";
import * as EnvironmentIdentity from "../environment/EnvironmentIdentity.ts";

// The GitHub App's events the linked relay forwards here, for whatever in the server would rather
// not wait for its next poll. Each comes as a JWT signed by the relay this environment linked to;
// one that fails a check is refused, and nothing of an event is kept but its ID.
// A listener hears events from when it starts listening. One that falls behind loses the oldest,
// and with no listener an event is dropped: polling finds whatever it said, a little later.

export class GitHubEventRejected extends Schema.TaggedError<GitHubEventRejected>()("GitHubEventRejected", {}) {}
export class GitHubEventReplayed extends Schema.TaggedError<GitHubEventReplayed>()("GitHubEventReplayed", {}) {}

// The relay gives each event 60 seconds.
const LIFETIME_SECONDS = 60;
// What a listener that falls behind may still catch up on.
const BUFFERED = 256;
const decodePayload = Schema.decodeUnknownEffect(GitHubEventPayload);

export class GitHubEvents extends Context.Service<
  GitHubEvents,
  {
    // Checks one event as the relay sent it, then publishes it.
    readonly receive: (token: string) => Effect.Effect<void, CloudLink.CloudLinkError | CloudLink.NotLinked | GitHubEventRejected | GitHubEventReplayed>;
    readonly events: Stream.Stream<GitHubEvent>;
  }
>()("runnerbox/server/github/GitHubEvents") {}

const make = Effect.gen(function* () {
  const cloud = yield* CloudLink.CloudLink;
  const auth = yield* AuthStore.AuthStore;
  const { descriptor } = yield* EnvironmentIdentity.EnvironmentIdentity;
  const audience = environmentAudience(descriptor.environmentId);
  // Sliding, so publishing never waits on a listener and holds at most BUFFERED events.
  const published = yield* PubSub.sliding<GitHubEvent>(BUFFERED);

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
    if (payload.environmentId !== descriptor.environmentId || payload.sub !== linked.cloudUserId || !boundedLifetime(payload, now, LIFETIME_SECONDS)) {
      return yield* new GitHubEventRejected();
    }
    // Past `exp` the lifetime check refuses it anyway, so its ID is kept until then. An ID that
    // can't be written down counts as seen, as the relay's other requests do.
    const fresh = yield* auth.consumeOnce(`github-event:${payload.jti}`, payload.exp * 1000).pipe(Effect.orElseSucceed(() => false));
    if (!fresh) return yield* new GitHubEventReplayed();
    yield* PubSub.publish(published, payload.event);
  });

  return GitHubEvents.of({ receive, events: Stream.fromPubSub(published) });
});

export const layer = Layer.effect(GitHubEvents, make);
