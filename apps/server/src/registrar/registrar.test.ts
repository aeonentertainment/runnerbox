import assert from "node:assert/strict";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { registrarSocketPath } from "runnerbox/src/registrar/protocol.ts";
import { serveDemand } from "runnerbox/src/registrar/serve-demand.ts";
import { serveRegistrar } from "runnerbox/src/registrar/serve-registrar.ts";
import * as ServerPaths from "../config/ServerPaths.ts";
import { GitHubSignIn } from "../github/GitHubSignIn.ts";
import { RunnerQueue } from "../runners/RunnerQueue.ts";
import * as RegistrarSocket from "./RegistrarSocket.ts";
import { make, RunnerRegistrar, type RunnerCalls } from "./RunnerRegistrar.ts";

const dir = await mkdtemp(join(tmpdir(), "runnerbox-registrar-"));
after(() => rm(dir, { recursive: true }));

const signedIn = (token: string | null) =>
  Layer.succeed(
    GitHubSignIn,
    GitHubSignIn.of({
      app: { slug: "example-app", name: "Example App" },
      status: Effect.succeed({ account: token ? "octocat" : null, pending: null, failure: null, epoch: 0 }),
      start: Effect.void,
      cancel: Effect.void,
      signOut: Effect.void,
      token: Effect.succeed(token),
      refused: () => Effect.void,
      changed: Stream.empty,
    }),
  );

// GitHub's runner calls, recording which token and scope each was given.
function fakeCalls({ publicOrg = false } = {}) {
  const seen: string[] = [];
  const calls: RunnerCalls = {
    refusePublic: async (scope, token) => {
      seen.push(`public? ${JSON.stringify(scope)} ${token}`);
      if (publicOrg) throw new Error("example-org's default runner group allows public repositories");
    },
    mint: async ({ scope, token, runnerName, label }) => {
      seen.push(`mint ${JSON.stringify(scope)} ${token} ${runnerName} ${label}`);
      return { runnerId: 7, jitConfig: "not-a-real-jit-config" };
    },
    remove: async ({ runnerId }) => void seen.push(`remove ${runnerId}`),
    anyBusy: async ({ runnerIds }) => runnerIds.includes(7),
  };
  return { calls, seen };
}

// A queue whose last look found these jobs waiting, by label, or none yet.
const queue = (waiting: Record<string, number> | null) => Layer.succeed(RunnerQueue, RunnerQueue.of({ changes: Stream.empty, demand: Effect.succeed(waiting) }));

// Runs serve's socket for one test, in its own state directory, and hands `up`'s client to `use`.
async function withServe(
  name: string,
  token: string | null,
  calls: RunnerCalls,
  use: (registrar: ReturnType<typeof serveRegistrar>, stateDir: string) => Promise<void>,
  waiting: Record<string, number> | null = null,
) {
  const stateDir = join(dir, name);
  const registrar = Layer.effect(RunnerRegistrar, make(calls)).pipe(Layer.provide(Layer.mergeAll(signedIn(token), queue(waiting))));
  const layer = RegistrarSocket.layer.pipe(Layer.provide(Layer.mergeAll(registrar, ServerPaths.layer(stateDir))));
  await Effect.runPromise(Effect.scoped(Layer.build(layer).pipe(Effect.andThen(Effect.promise(() => use(serveRegistrar({ org: "example-org", allowPublicRepos: false, stateDir }), stateDir))))));
}

test("up registers, checks and removes runners through serve, which alone holds the sign-in", async () => {
  const { calls, seen } = fakeCalls();
  await withServe("ok", "user-token", calls, async (registrar, stateDir) => {
    assert.deepEqual(await registrar.mint("box-linux-1", "example-linux"), { runnerId: 7, jitConfig: "not-a-real-jit-config" });
    assert.equal(await registrar.anyBusy([7, 8]), true);
    await registrar.remove(7);
    // Only this user can reach the socket.
    assert.equal((await stat(join(stateDir, ".server", "registrar"))).mode & 0o777, 0o700);
    assert.equal((await stat(registrarSocketPath(stateDir))).mode & 0o777, 0o600);
  });
  assert.deepEqual(seen, ['public? {"org":"example-org"} user-token', 'mint {"org":"example-org"} user-token box-linux-1 example-linux', "remove 7"]);
});

test("serve refuses to register for an org public repositories can reach, and says so to up", async () => {
  const { calls, seen } = fakeCalls({ publicOrg: true });
  await withServe("public", "user-token", calls, async (registrar) => {
    await assert.rejects(registrar.mint("box-linux-1", "example-linux"), /allows public repositories/);
  });
  assert.ok(!seen.some((line) => line.startsWith("mint")));
});

test("signed out, serve answers why instead of registering", async () => {
  await withServe("signed-out", null, fakeCalls().calls, async (registrar) => {
    await assert.rejects(registrar.mint("box-linux-1", "example-linux"), /isn't signed in to GitHub/);
  });
});

test("without serve running, up says where it looked", async () => {
  const registrar = serveRegistrar({ org: "example-org", allowPublicRepos: false, stateDir: join(dir, "nobody") });
  await assert.rejects(registrar.mint("box-linux-1", "example-linux"), /Is runnerbox serve running/);
});

test("a pool hears how many jobs wait for each of its labels, and nothing when serve doesn't know", async () => {
  await withServe("demand", null, fakeCalls().calls, async (_registrar, stateDir) => {
    const demand = serveDemand(stateDir, ["example-linux", "example-light"]);
    assert.deepEqual(await demand(), new Map([["example-linux", 3], ["example-light", 0]]));
  }, { "example-linux": 3, other: 9 });
  await withServe("no-demand", null, fakeCalls().calls, async (_registrar, stateDir) => {
    assert.equal(await serveDemand(stateDir, ["example-linux"])(), null);
  });
  assert.equal(await serveDemand(join(dir, "nobody"), ["example-linux"])(), null);
});
