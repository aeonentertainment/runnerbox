import { DESCRIPTOR_PATH, DPOP_HEADER, EnvironmentDescriptor, PairResponse, PROTOCOL_VERSION, WsTicketResponse } from "@runnerbox/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { newServerNonce, verifyServerProof } from "./serverProof.ts";

export class ConnectionError extends Schema.TaggedError<ConnectionError>()("ConnectionError", {
  reason: Schema.Literals(["unreachable", "unauthorized", "wrong_environment", "incompatible", "pairing_rejected", "tunnel_failed", "relay_refused", "already_paired", "no_keychain", "server_unproven", "relay_unpinned", "pin_conflict", "key_unconfirmed", "membership_ended", "link_gone", "pairing_unbound", "pairing_ended", "pairing_lost", "key_failed", "no_storage", "catalog_unusable"]),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message() {
    switch (this.reason) {
      case "unreachable":
        return "The server didn't answer.";
      case "unauthorized":
        return "The server no longer accepts this pairing. Pair again.";
      case "pairing_ended":
        // A browser's pairing ends on its own after 30 days unused, as well as when revoked.
        return "This pairing ended: it was revoked, or went 30 days unused. Pair again.";
      case "pairing_lost":
        return "This browser lost the key this pairing is bound to, so it can't be used. Forget it and pair again.";
      case "key_failed":
        return "This browser couldn't make a key to bind the pairing to.";
      case "pairing_unbound":
        return "This server can't pair with the web app yet. Update runnerbox on it.";
      case "wrong_environment":
        return "A different runnerbox server answers at this address.";
      case "incompatible":
        return "This server speaks a different protocol version.";
      case "pairing_rejected":
        return "That pairing code is wrong, used or expired.";
      case "tunnel_failed":
        return "The SSH forward couldn't be opened.";
      case "already_paired":
        return "This environment is already saved. Forget it first to pair it again.";
      case "server_unproven":
        return "The server at this address can't prove it's the machine you paired with. If you reinstalled it, forget the environment and pair again.";
      case "no_keychain":
        return "The system keychain isn't available, so runnerbox can't keep a pairing safely. Set up a keychain (on Linux, GNOME Keyring or KWallet) and try again.";
      case "catalog_unusable":
        return "Runnerbox can't use the file that keeps its saved machines, so the code wasn't used and can still pair.";
      case "no_storage":
        return "This browser won't let the page keep a pairing, as some private windows don't. Pair from a normal window.";
      case "relay_unpinned":
        return "The relay didn't say which key this environment linked with, so it can't be checked here. The relay needs updating.";
      case "pin_conflict":
        // Neither side is favoured: either can be the one that copied the other's ID.
        return "Two machines claim the same identity but hold different keys, so one of them isn't that machine. Forget the one you don't recognise. If you recognise neither, remove both and ask whoever runs the machine.";
      case "key_unconfirmed":
        return "This environment's key was never confirmed. Reach it once at its own address, then add the link. If that address is gone for good, forget the environment and add the link.";
      case "relay_refused":
        return "Runnerbox Connect couldn't reach this environment. Check you're signed in and it's online.";
      case "membership_ended":
        return "You're no longer in the organization this environment belongs to. Once one of its admins adds you back, Retry now reconnects.";
      case "link_gone":
        // The relay says the same for a link that was removed, never made, or isn't the person's to see.
        return "Runnerbox Connect has no link to this machine for you through this owner. If it's linked again, Retry now tries again.";
    }
  }
}

// Signs a DPoP proof for one request, for sessions bound to a key: those bought through Connect,
// and those the hosted app pairs.
export type ProveRequest = (request: { method: string; url: string }) => Promise<string>;

const request = (url: string, init: RequestInit, failure: { status: number; reason: ConnectionError["reason"] } | null = null, prove?: ProveRequest) =>
  Effect.tryPromise({
    try: async () => {
      const headers = new Headers(init.headers);
      if (prove) headers.set(DPOP_HEADER, await prove({ method: init.method ?? "GET", url }));
      return fetch(url, { ...init, headers, cache: "no-store" });
    },
    // A proof that can't be signed says why itself; anything else is the network.
    catch: (cause) => (cause instanceof ConnectionError ? cause : new ConnectionError({ reason: "unreachable", cause })),
  }).pipe(
    Effect.flatMap((response) =>
      failure && response.status === failure.status
        ? Effect.fail(new ConnectionError({ reason: failure.reason }))
        : response.ok
          ? Effect.tryPromise({ try: () => response.json(), catch: (cause) => new ConnectionError({ reason: "unreachable", cause }) })
          : Effect.fail(new ConnectionError({ reason: "unreachable", cause: new Error(`HTTP ${response.status}`) })),
    ),
  );

// The part of a descriptor that proves the server holds a key, read before the rest.
const ProofClaim = Schema.Struct({ environmentId: Schema.String, publicKey: Schema.String, proof: Schema.String });

const decode = <S extends Schema.Top & { readonly DecodingServices: never }>(schema: S) =>
  Effect.flatMap((body: unknown) =>
    Schema.decodeUnknownEffect(schema)(body).pipe(Effect.mapError((cause) => new ConnectionError({ reason: "incompatible", cause }))),
  );

// The descriptor, once the server has signed a fresh nonce with the key it names. With an
// `expected` environment, that must be its ID and, once pinned, its key. Nothing that carries a
// credential goes to a server before this passes. With a pin, the server proves it before anything
// else it says is believed, so a host that proves nothing can't claim to speak another protocol.
export const fetchProvenDescriptor = (baseUrl: string, expected?: { readonly environmentId: string; readonly serverPublicKey?: string | undefined }) =>
  Effect.gen(function* () {
    const nonce = newServerNonce();
    const url = new URL(DESCRIPTOR_PATH, baseUrl);
    url.searchParams.set("nonce", nonce);
    const body = yield* request(url.href, {});
    if (expected?.serverPublicKey !== undefined) {
      const unproven = new ConnectionError({ reason: "server_unproven" });
      const claim = yield* Schema.decodeUnknownEffect(ProofClaim)(body).pipe(Effect.mapError(() => unproven));
      if (claim.environmentId !== expected.environmentId) return yield* new ConnectionError({ reason: "wrong_environment" });
      if (claim.publicKey !== expected.serverPublicKey || !verifyServerProof({ ...claim, nonce })) return yield* unproven;
    }
    const descriptor = yield* Effect.succeed(body).pipe(decode(EnvironmentDescriptor));
    const { publicKey, proof } = descriptor;
    // A server from before keys were pinned has neither, and is too old for this client.
    if (descriptor.protocolVersion !== PROTOCOL_VERSION || publicKey === undefined || proof === undefined) return yield* new ConnectionError({ reason: "incompatible" });
    if (expected && descriptor.environmentId !== expected.environmentId) return yield* new ConnectionError({ reason: "wrong_environment" });
    if (expected?.serverPublicKey !== undefined && publicKey !== expected.serverPublicKey) return yield* new ConnectionError({ reason: "server_unproven" });
    if (!verifyServerProof({ publicKey, environmentId: descriptor.environmentId, nonce, proof })) return yield* new ConnectionError({ reason: "server_unproven" });
    return { ...descriptor, publicKey };
  });

export const pairWithCode = (baseUrl: string, code: string, label: string, prove?: ProveRequest) =>
  request(
    new URL("/api/auth/pair", baseUrl).href,
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code, label }) },
    { status: 401, reason: "pairing_rejected" },
    prove,
  ).pipe(decode(PairResponse));

export const issueTicket = (baseUrl: string, token: string, prove?: ProveRequest) =>
  request(
    new URL("/api/auth/ws-ticket", baseUrl).href,
    { method: "POST", headers: { authorization: `Bearer ${token}` } },
    { status: 401, reason: "unauthorized" },
    prove,
  ).pipe(decode(WsTicketResponse));
