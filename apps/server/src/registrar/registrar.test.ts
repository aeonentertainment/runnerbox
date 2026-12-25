import { GitHubRefused } from "runnerbox/src/github/github-refused.ts";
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
import * as PoolScopes from "../runners/PoolScopes.ts";
import { RunnerQueue } from "../runners/RunnerQueue.ts";
import * as RegistrarSocket from "./RegistrarSocket.ts";
import { make, RunnerRegistrar, type RunnerCalls } from "./RunnerRegistrar.ts";

const dir = await mkdtemp(join(tmpdir(), "rbx-"));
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
    // Runner 8 is on a job, 9 is gone, and GitHub asks callers to wait a minute about 10.
    remove: async ({ runnerId }) => {
      seen.push(`remove ${runnerId}`);
      if (runnerId === 10) throw new GitHubRefused("GitHub returned 403", 60_000);
      return runnerId === 8 ? "busy" : runnerId === 9 ? "gone" : "removed";
    },
    anyBusy: async ({ runnerIds }) => runnerIds.includes(7),
    removeDead: async ({ token, prefix, before }) => {
      seen.push(`dead ${token} ${prefix} ${before}`);
      return [`${prefix}-1-1700000000`];
    },
    // 2.338.0 has a date GitHub set; 2.339.1 has none yet.
    runnerEnd: async ({ scope, token, version }) => {
      seen.push(`end ${JSON.stringify(scope)} ${token} ${version}`);
      return version === "2.338.0" ? "2027-01-04T16:53:28Z" : null;
    },
  };
  return { calls, seen };
}

type Waiting = ReadonlyArray<{ repo: string; label: string }> | null;
// A queue whose last look found these jobs waiting, or none yet.
const queue = (waiting: Waiting) => Layer.succeed(RunnerQueue, RunnerQueue.of({ changes: Stream.empty, demand: Effect.succeed(waiting), look: Effect.void }));

// Runs serve's socket for one test, in its own state directory, and hands `up`'s client to `use`.
async function withServe(
  name: string,
  token: string | null,
  calls: RunnerCalls,
  use: (registrar: ReturnType<typeof serveRegistrar>, stateDir: string) => Promise<void>,
  waiting: Waiting = null,
) {
  const stateDir = join(dir, name);
  const registrar = Layer.effect(RunnerRegistrar, make(calls)).pipe(Layer.provide(Layer.mergeAll(signedIn(token), queue(waiting), PoolScopes.layer)));
  const layer = RegistrarSocket.layer.pipe(Layer.provide(Layer.mergeAll(registrar, ServerPaths.layer(stateDir))));
  await Effect.runPromise(Effect.scoped(Layer.build(layer).pipe(Effect.andThen(Effect.promise(() => use(serveRegistrar({ org: "example-org", allowPublicRepos: false, stateDir }), stateDir))))));
}

test("up registers, checks and removes runners through serve, which alone holds the sign-in", async () => {
  const { calls, seen } = fakeCalls();
  await withServe("ok", "user-token", calls, async (registrar, stateDir) => {
    assert.deepEqual(await registrar.mint("box-linux-1", "example-linux"), { runnerId: 7, jitConfig: "not-a-real-jit-config" });
    assert.equal(await registrar.anyBusy([7, 8]), true);
    assert.deepEqual([await registrar.remove(7), await registrar.remove(8), await registrar.remove(9)], ["removed", "busy", "gone"]);
    await assert.rejects(registrar.remove(10), (error: unknown) => error instanceof GitHubRefused && error.retryAfterMs === 60_000);
    assert.deepEqual(await registrar.removeDead("box-linux", 1_700_000_500), ["box-linux-1-1700000000"]);
    assert.deepEqual([await registrar.runnerEnd("2.338.0"), await registrar.runnerEnd("2.339.1")], ["2027-01-04T16:53:28Z", null]);
    await assert.rejects(registrar.runnerEnd("2.339.1; rm -rf /"), /isn't a runner version/);
    // Only this user can reach the socket.
    assert.equal((await stat(join(stateDir, ".server", "registrar"))).mode & 0o777, 0o700);
    assert.equal((await stat(registrarSocketPath(stateDir))).mode & 0o777, 0o600);
  });
  assert.deepEqual(seen, ['public? {"org":"example-org"} user-token', 'mint {"org":"example-org"} user-token box-linux-1 example-linux', "remove 7", "remove 8", "remove 9", "remove 10", "dead user-token box-linux 1700000500", 'end {"org":"example-org"} user-token 2.338.0', 'end {"org":"example-org"} user-token 2.339.1']);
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

test("a pool hears how many jobs wait for each kind, by its label in its own org, and nothing when serve doesn't know", async () => {
  const kinds = [
    { name: "linux", want: { label: "example-linux", org: "example-org" } },
    { name: "other", want: { label: "example-linux", org: "second-org" } },
    { name: "light", want: { label: "example-light", org: "example-org" } },
    { name: "one", want: { label: "example-linux", repo: "owner/name" } },
  ];
  const jobs = [
    { repo: "Example-Org/app", label: "example-linux" },
    { repo: "example-org/web", label: "example-linux" },
    { repo: "second-org/api", label: "example-linux" },
    { repo: "owner/name", label: "example-linux" },
    { repo: "example-org/app", label: "ubuntu-24.04" },
  ];
  await withServe("demand", null, fakeCalls().calls, async (_registrar, stateDir) => {
    assert.deepEqual(await serveDemand(stateDir, kinds)(), new Map([["linux", 2], ["other", 1], ["light", 0], ["one", 1]]));
  }, jobs);
  await withServe("no-demand", null, fakeCalls().calls, async (_registrar, stateDir) => {
    assert.equal(await serveDemand(stateDir, kinds)(), null);
  });
  assert.equal(await serveDemand(join(dir, "nobody"), kinds)(), null);
});
