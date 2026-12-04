import { mock } from "node:test";
import { CONNECT_ROLE_SCOPES, ConnectRequest, type ConnectRole } from "@runnerbox/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { TEST_GRANT } from "./connectGrant.ts";
import type { startTestServer } from "./testServer.ts";

const decodeRequest = Schema.decodeUnknownSync(Schema.fromJsonString(ConnectRequest));

// The relay at `relayUrl` for a client test against a real server, faked by catching `fetch`. A
// connect is answered as the real relay answers it: with a one-time credential `server` mints for
// the client key the request names, granted for the organization it names or else the person's own
// link, with the person's role there from `roles`, keyed by owner ID. Someone with no role in that
// organization is refused `not_a_member`, as the relay refuses a removed member. Every request's
// authorization and named organization are kept, in order.
export function fakeConnectRelay(input: {
  relayUrl: string;
  server: Awaited<ReturnType<typeof startTestServer>>;
  environmentId: string;
  roles: Readonly<Record<string, ConnectRole>>;
}) {
  const realFetch = globalThis.fetch;
  const tokens: Array<string | null> = [];
  const asked: Array<string | null> = [];
  const fetchMock = mock.method(globalThis, "fetch", async (request: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(request instanceof Request ? request.url : request);
    if (url.origin !== input.relayUrl) return realFetch(request, init);
    tokens.push(new Headers(init?.headers).get("authorization"));
    const { clientProofKeyThumbprint, owner } = decodeRequest(String(init?.body));
    asked.push(owner?.id ?? null);
    const ownerId = owner?.id ?? TEST_GRANT.ownerId;
    const role = input.roles[ownerId];
    if (role === undefined) return Response.json({ error: "not_a_member" }, { status: 403 });
    const grant = { ...TEST_GRANT, ownerId, role };
    const { code } = await Effect.runPromise(input.server.auth.createPairingCode(CONNECT_ROLE_SCOPES[role], { proofKeyThumbprint: clientProofKeyThumbprint, connect: grant }));
    return Response.json({ environmentId: input.environmentId, httpBaseUrl: input.server.tunnelBaseUrl, credential: code, expiresAt: new Date(Date.now() + 60_000).toISOString() });
  });
  return { tokens, asked, restore: () => fetchMock.mock.restore() };
}
