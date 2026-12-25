import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import type { AuthScope, RpcMethod } from "@runnerbox/contracts";
import * as AuthStore from "../auth/AuthStore.ts";
import * as CloudLink from "../cloud/CloudLink.ts";
import * as ListeningPorts from "../config/ListeningPorts.ts";
import * as GitHubEvents from "../github/GitHubEvents.ts";
import * as GitHubEventSubscriptions from "../github/GitHubEventSubscriptions.ts";
import * as Monitors from "../monitors/Monitors.ts";
import * as Alerts from "../alerts/Alerts.ts";
import * as ReviewRuns from "../reviews/ReviewRuns.ts";
import * as ReviewWatch from "../reviews/ReviewWatch.ts";
import * as QueueConfig from "../runners/QueueConfig.ts";
import * as WebApp from "../web/WebApp.ts";
import { layerApp, type UpdateWiring } from "../server.ts";
import { makeFakeProvider } from "./FakeProvider.ts";
import { writeFixtures } from "./fixtures.ts";

// Tests never reach a real provider: a server without a scripted one has none available.
const makeFakeProviderUnavailable = () => makeFakeProvider({ turns: [], available: false });

// A real server on random loopback ports over freshly written fixture logs, in a temporary
// directory that `close` removes. Pass `stateDir` to start again over an earlier server's files,
// and `close(false)` to keep them. Threads use `provider`, or one that's never available, and run
// Codex only when given `codex`. Updates use `updates`, or a build from a checkout that isn't
// supervised.
// Test servers never read a real report.env or reach GitHub unless a test says where, and never
// look for local model servers on this machine's real ports: port 9 is discard, which nothing
// on a test machine listens on.
const CLOSED_LOCAL_PORTS = { ollama: 9, lmstudio: 9, llamacpp: 9, vllm: 9 };
const NO_QUEUE = { apiBase: "http://127.0.0.1:9", reportEnvPath: "/nonexistent/report.env", timing: { pollMs: 50, slowMs: 200, maxBackoffMs: 400, idleMs: 200, checkMs: 20 } };

// `effect` with the clock `ms` ahead of the real one.
const later = <A, E>(effect: Effect.Effect<A, E>, ms: number) =>
  Clock.clockWith((clock) =>
    effect.pipe(
      Effect.provideService(Clock.Clock, {
        currentTimeMillisUnsafe: () => clock.currentTimeMillisUnsafe() + ms,
        currentTimeMillis: Effect.map(clock.currentTimeMillis, (at) => at + ms),
        currentTimeNanosUnsafe: () => clock.currentTimeNanosUnsafe() + BigInt(ms) * 1_000_000n,
        currentTimeNanos: Effect.map(clock.currentTimeNanos, (at) => at + BigInt(ms) * 1_000_000n),
        monotonicTimeNanosUnsafe: () => clock.monotonicTimeNanosUnsafe(),
        monotonicTimeNanos: clock.monotonicTimeNanos,
        sleep: (duration) => clock.sleep(duration),
      }),
    ),
  );

export async function startTestServer(
  options: {
    fixtures?: boolean;
    stateDir?: string;
    provider?: ReturnType<typeof makeFakeProvider>;
    codex?: ReturnType<typeof makeFakeProvider>;
    withoutMethods?: ReadonlyArray<RpcMethod>;
    queue?: QueueConfig.QueueConfig["Service"];
    updates?: UpdateWiring;
    // The app's files at `/`; none unless given.
    webApp?: ReadonlyMap<string, Uint8Array> | null;
    // Runs on the state directory before the server reads it.
    prepare?: (stateDir: string) => Promise<void>;
    // Where looking for local model servers goes, so a test never knocks on this machine's real ports.
    localPorts?: Partial<Record<"ollama" | "lmstudio" | "llamacpp" | "vllm", number>>;
  } = {},
) {
  // Short, because `serve` listens on a socket in here: macOS caps a socket path at 103 bytes, and
  // its temp directory uses 49 of them.
  const stateDir = options.stateDir ?? (await mkdtemp(join(tmpdir(), "rbx-")));
  const now = Date.now();
  if (options.stateDir === undefined && options.fixtures !== false) await writeFixtures(stateDir, now);
  await options.prepare?.(stateDir);
  const provider = options.provider ?? makeFakeProviderUnavailable();
  const scope = Effect.runSync(Scope.make());
  // Two loopback listeners, the one apps use and the tunnel-facing one, each on a port the system
  // picks as it binds, so no other test can take it in between. Their ports are read back once up.
  const context = await Effect.runPromise(Layer.buildWithScope(layerApp({ host: "127.0.0.1", port: 0, tunnelPort: 0, stateDir, provider: provider.layer, ...(options.codex ? { codex: options.codex.codexLayer } : {}), withoutMethods: options.withoutMethods ?? [], queue: QueueConfig.layerTest(options.queue ?? NO_QUEUE), ...(options.updates ? { updates: options.updates } : {}), localPorts: options.localPorts ?? CLOSED_LOCAL_PORTS, webApp: WebApp.layerTest(options.webApp ?? null) }), scope));
  const listening = Context.get(context, ListeningPorts.ListeningPorts);
  const [port, tunnelPort] = await Effect.runPromise(Effect.all([Deferred.await(listening.local), Deferred.await(listening.tunnel)]));
  const auth = Context.get(context, AuthStore.AuthStore);
  const cloudLink = Context.get(context, CloudLink.CloudLink);
  const githubEvents = Context.get(context, GitHubEvents.GitHubEvents);
  const githubSubscriptions = Context.get(context, GitHubEventSubscriptions.GitHubEventSubscriptions);
  const monitors = Context.get(context, Monitors.Monitors);
  const reviewWatch = Context.get(context, ReviewWatch.ReviewWatch);
  const reviewRuns = Context.get(context, ReviewRuns.ReviewRuns);
  const alerts = Context.get(context, Alerts.Alerts);
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    port,
    // Where the relay's fake tunnel delivers, as `cloudflared` would.
    tunnelBaseUrl: `http://127.0.0.1:${tunnelPort}`,
    tunnelPort,
    cloudLink,
    githubEvents,
    // Subscribes to GitHub events now, if anything calls for it, instead of waiting for the minute.
    checkGitHubSubscriptions: () => Effect.runPromise(githubSubscriptions.check),
    // Runs a monitor pass now, instead of waiting for the next 15 minutes.
    checkMonitors: () => Effect.runPromise(monitors.check),
    // Checks the alert rules now, instead of waiting for the next minute.
    checkAlerts: () => Effect.runPromise(alerts.check),
    // Runs the pass that reviews unasked now, instead of waiting for the next minute.
    checkReviews: () => Effect.runPromise(reviewWatch.check),
    // The same pass, with its clock `ms` ahead, for what waits on time, such as a status settled only
    // once two passes a minute apart missed its pull request.
    checkReviewsLater: (ms: number) => Effect.runPromise(later(reviewWatch.check, ms)),
    // Checks the alert rules now, with the clock `ms` ahead, or behind for a negative `ms`.
    checkAlertsLater: (ms: number) => Effect.runPromise(later(alerts.check, ms)),
    // Whether the server still holds a review of the pull request: queued, running, or posting a
    // review already kept as done. Until it lets go, a pass or a start turns the next one away.
    reviewing: (repo: string, number: number) => Effect.runPromise(reviewRuns.running(repo, number)),
    auth,
    stateDir,
    now,
    createPairingCode: (scopes: ReadonlyArray<AuthScope>) => Effect.runPromise(auth.createPairingCode(scopes)),
    mintMcpToken: () => Effect.runPromise(auth.mintMcpToken("agent")).then(({ token }) => token),
    close: async (remove = true) => {
      await Effect.runPromise(Scope.close(scope, Exit.void));
      if (remove) await rm(stateDir, { recursive: true, force: true, maxRetries: 5 });
    },
  };
}
