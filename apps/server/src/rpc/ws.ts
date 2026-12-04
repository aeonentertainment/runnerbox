import { RPC_METHODS, type RpcMethod, RunnerboxRpcGroup } from "@runnerbox/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as RpcServer from "effect/rpc/RpcServer";
import * as AuthStore from "../auth/AuthStore.ts";
import * as CloudLink from "../cloud/CloudLink.ts";
import * as Handlers from "./handlers.ts";
import * as RpcAuthorization from "./RpcAuthorization.ts";

// The RPC socket. Each connection redeems a ticket, then gets its own server whose middleware
// checks every call against that session's scopes. Revoking the session closes the socket.
// `without` leaves methods out, as a build older than them would, for tests and the fake server.
export const layer = (entry: AuthStore.Entry, without: ReadonlyArray<RpcMethod> = []) => HttpRouter.add(
  "GET",
  "/ws",
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const store = yield* AuthStore.AuthStore;
    const cloud = yield* CloudLink.CloudLink;
    const ticket = Option.getOrUndefined(HttpServerRequest.toURL(request))?.searchParams.get("ticket") ?? "";
    const session = yield* store.redeemTicket(ticket, entry);
    if (!session) return HttpServerResponse.jsonUnsafe({ error: "invalid_ticket" }, { status: 401 });
    // The link may have changed since the ticket was issued; LinkWatch closes sockets it no longer admits.
    if (entry === "tunnel" && !(yield* cloud.admits(session))) return HttpServerResponse.jsonUnsafe({ error: "invalid_ticket" }, { status: 401 });
    const { protocol, httpEffect } = yield* RpcServer.makeProtocolWithHttpEffectWebsocket;
    const group = RunnerboxRpcGroup.omit(...without);
    yield* RpcServer.make(group, { disableFatalDefects: true }).pipe(
      Effect.provideService(RpcServer.Protocol, protocol),
      Effect.provide(Layer.merge(Handlers.layer(session, Object.values(RPC_METHODS).filter((method) => !without.includes(method))), RpcAuthorization.layer(session.scopes))),
      Effect.forkScoped,
    );
    return yield* Effect.raceFirst(httpEffect, store.revoked(session.id).pipe(Effect.as(HttpServerResponse.empty({ status: 410 }))));
  }).pipe(Effect.provide(RpcSerialization.layerJson)),
);
