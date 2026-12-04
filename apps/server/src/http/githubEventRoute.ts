import { GitHubEventDelivery } from "@runnerbox/contracts";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as GitHubEvents from "../github/GitHubEvents.ts";

// Where the linked relay forwards the GitHub App's events, on the tunnel listener only. The relay
// sends no Origin, so one means a browser page, refused before anything is read. A real event is
// a couple of kilobytes, so a body past the limit is refused unread.
const MAX_BODY = ByteSize.kilobytes(64);

const respond = (body: unknown, status: number) => HttpServerResponse.jsonUnsafe(body, { status, headers: { "cache-control": "no-store" } });

export const layer = HttpRouter.add(
  "POST",
  "/api/github/events",
  Effect.gen(function* () {
    if ((yield* HttpServerRequest.HttpServerRequest).headers.origin !== undefined) return respond({ error: "origin_refused" }, 403);
    const events = yield* GitHubEvents.GitHubEvents;
    const { event } = yield* HttpServerRequest.schemaBodyJson(GitHubEventDelivery).pipe(Effect.provideService(HttpIncomingMessage.MaxBodySize, MAX_BODY));
    yield* events.receive(event);
    return respond({ ok: true }, 202);
  }).pipe(
    Effect.catchTags({
      NotLinked: () => Effect.succeed(respond({ error: "not_linked" }, 404)),
      GitHubEventRejected: () => Effect.succeed(respond({ error: "proof_rejected" }, 401)),
      GitHubEventReplayed: () => Effect.succeed(respond({ error: "proof_replayed" }, 409)),
      CloudLinkError: () => Effect.succeed(respond({ error: "internal_error" }, 500)),
      SchemaError: () => Effect.succeed(respond({ error: "invalid_request" }, 400)),
      HttpServerError: (error) =>
        Effect.succeed(error.reason._tag === "RequestParseError" && error.reason.reason === "BodyTooLarge" ? respond({ error: "payload_too_large" }, 413) : respond({ error: "invalid_request" }, 400)),
    }),
  ),
);
