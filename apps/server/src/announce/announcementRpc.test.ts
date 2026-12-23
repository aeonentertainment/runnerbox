import assert from "node:assert/strict";
import { test } from "node:test";
import { openSession, pairWithCode } from "@runnerbox/client-runtime";
import { ALL_SCOPES, type AuthScope } from "@runnerbox/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { startTestServer } from "../testing/testServer.ts";

test("only a session that manages access reads or turns off the announcement", async () => {
  const server = await startTestServer({});
  const session = async <A, E>(scopes: ReadonlyArray<AuthScope>, use: (client: Effect.Success<ReturnType<typeof openSession>>["client"]) => Effect.Effect<A, E>) => {
    const { code } = await server.createPairingCode(scopes);
    const { token } = await Effect.runPromise(pairWithCode(server.baseUrl, code, "app"));
    return Effect.runPromise(Effect.scoped(Effect.flatMap(openSession(server.baseUrl, token), ({ client }) => Effect.exit(use(client)))));
  };
  try {
    const off = await session(ALL_SCOPES, (client) => client["server.setAnnouncement"]({ enabled: false }));
    // A test server never announces, so it says so as `serve --no-announce` would.
    assert.ok(Exit.isSuccess(off));
    assert.deepEqual(off.value, { enabled: false, state: "serve_option" });
    const reader = ALL_SCOPES.filter((scope) => scope !== "access:write");
    for (const ask of [(client: Effect.Success<ReturnType<typeof openSession>>["client"]) => client["server.announcement"](), (client: Effect.Success<ReturnType<typeof openSession>>["client"]) => client["server.setAnnouncement"]({ enabled: true })]) {
      const refused = await session(reader, ask);
      assert.ok(Exit.isFailure(refused) && /access:write/.test(Cause.pretty(refused.cause)));
    }
  } finally {
    await server.close();
  }
});
