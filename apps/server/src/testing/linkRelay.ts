import { createServer } from "node:http";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { generateSigningKeyPair } from "@runnerbox/connect/jwt";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as AuthStore from "../auth/AuthStore.ts";
import * as CloudLink from "../cloud/CloudLink.ts";
import * as ServerPaths from "../config/ServerPaths.ts";
import * as EnvironmentIdentity from "../environment/EnvironmentIdentity.ts";
import { startTestServer } from "./testServer.ts";

// A stand-in for a relay's link, unlink and recovery routes, and servers that link to it.

export const RELAY = "https://relay.example.com";
export const reason = (exit: Exit.Exit<unknown, unknown>) => (Exit.isSuccess(exit) ? "ok" : Cause.pretty(exit.cause));

type Answer = { readonly status: number; readonly body: unknown };

// Answers a link with what `answer` gives for the owner the machine signed: that owner, or none,
// as a relay older than owners would. It keeps what the machine sent. `answers` sets what other
// routes say, and can change while a test runs.
export async function fakeLinkRelay(answer: (signedOwner: unknown) => Record<string, unknown>, answers: Record<string, Answer> = {}) {
  const { publicKey } = await generateSigningKeyPair();
  const seen: { path: string; body: Record<string, unknown> }[] = [];
  const routes: Record<string, Answer> = { "/v1/unlink": { status: 200, body: { ok: true } }, "/v1/recovery/register": { status: 200, body: { tunnelReleased: false } }, ...answers };
  let environment = "";
  const server = createServer(async (request, response) => {
    let text = "";
    for await (const chunk of request) text += chunk;
    const body = (text === "" ? {} : JSON.parse(text)) as Record<string, unknown>;
    const path = request.url ?? "";
    seen.push({ path, body });
    const json = (value: unknown, status = 200) => void response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
    if (path === "/v1/config") return json({ relayIssuer: RELAY, clerkFrontendApi: "clerk.example.com", cliClientId: "cli", desktopClientId: "desktop" });
    if (path === "/v1/link/challenge") return json({ challenge: "challenge", expiresAt: new Date(Date.now() + 60_000).toISOString() });
    if (path === "/v1/link") {
      const claims = JSON.parse(Buffer.from(String(body.proof).split(".")[1] ?? "", "base64url").toString()) as { owner?: unknown };
      return json({ environmentId: environment, httpBaseUrl: "https://rbx-1.example.com", tunnelId: "t1", connectorToken: "not-a-real-connector-token", relayIssuer: RELAY, relayPublicKey: publicKey, ...answer(claims.owner) });
    }
    const routed = routes[path];
    if (routed !== undefined) return json(routed.body, routed.status);
    response.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  return {
    url: `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`,
    seen,
    // The environment the relay answers for, as the real one learns it from the proof.
    answerFor: (environmentId: string) => void (environment = environmentId),
    answer: (path: string, answered: Answer) => void (routes[path] = answered),
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

// A server not yet linked, and relays that answer for it. `link` signs in as `user_admin` unless
// told who, or, given null, as a relay older than owners, which doesn't say.
export async function unlinkedServer(...relays: ReadonlyArray<Awaited<ReturnType<typeof fakeLinkRelay>>>) {
  const server = await startTestServer();
  const { environmentId } = (await (await fetch(`${server.baseUrl}/.well-known/runnerbox/environment`)).json()) as { environmentId: string };
  for (const relay of relays) relay.answerFor(environmentId);
  const link = async (relayUrl: string, input: { owner?: { kind: "org"; id: string }; userId?: string | null } = {}) => {
    const userId = input.userId === undefined ? "user_admin" : input.userId;
    return reason(await Effect.runPromise(Effect.exit(server.cloudLink.link({ relayUrl, accessToken: "token", tunnelPort: server.tunnelPort, ...(userId === null ? {} : { userId }), ...(input.owner === undefined ? {} : { owner: input.owner, policy: { membersOnly: true, githubAccounts: ["owner"] } }) }))));
  };
  return { server, link, state: () => Effect.runPromise(server.cloudLink.state) };
}

// Runs `use` on the link as the `link` and `unlink` commands do: in a process of their own, with
// an auth store and link of their own over the same state directory, apart from `serve`'s.
export const asAnotherProcess = <A, E>(stateDir: string, use: (link: CloudLink.CloudLink["Service"]) => Effect.Effect<A, E>) =>
  Effect.runPromise(
    Effect.gen(function* () {
      return yield* use(yield* CloudLink.CloudLink);
    }).pipe(
      Effect.provide(CloudLink.layer.pipe(Layer.provideMerge(Layer.mergeAll(AuthStore.layer, EnvironmentIdentity.layer(undefined))), Layer.provideMerge(ServerPaths.layer(stateDir)), Layer.provideMerge(NodeServices.layer))),
    ),
  );
