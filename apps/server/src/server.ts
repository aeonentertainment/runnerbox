import * as MachineSetup from "./setup/MachineSetup.ts";
import * as RegistrarSocket from "./registrar/RegistrarSocket.ts";
import * as RunnerRegistrar from "./registrar/RunnerRegistrar.ts";
import * as AlertDelivery from "./alerts/AlertDelivery.ts";
import * as Alerts from "./alerts/Alerts.ts";
import * as Announcement from "./announce/Announcement.ts";
import { createServer } from "node:http";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import type { RpcMethod } from "@runnerbox/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as Deferred from "effect/Deferred";
import * as Attachments from "./attachments/Attachments.ts";
import * as AuthStore from "./auth/AuthStore.ts";
import * as CloudLink from "./cloud/CloudLink.ts";
import * as LinkWatch from "./cloud/LinkWatch.ts";
import * as Connector from "./cloud/connector.ts";
import * as ListeningPorts from "./config/ListeningPorts.ts";
import * as LocalEndpoint from "./config/LocalEndpoint.ts";
import * as ServerPaths from "./config/ServerPaths.ts";
import * as EnvironmentIdentity from "./environment/EnvironmentIdentity.ts";
import * as GitHub from "./github/GitHub.ts";
import * as GitHubEvents from "./github/GitHubEvents.ts";
import * as GitHubEventSubscriptions from "./github/GitHubEventSubscriptions.ts";
import * as GitHubSignIn from "./github/GitHubSignIn.ts";
import * as RelayGitHub from "./github/RelayGitHub.ts";
import * as ReviewBot from "./github/ReviewBot.ts";
import * as DailyTotals from "./history/DailyTotals.ts";
import * as Reruns from "./reruns/Reruns.ts";
import * as FlakyTests from "./flaky/FlakyTests.ts";
import * as JobLogs from "./jobLogs/JobLogs.ts";
import * as JobHistory from "./history/JobHistory.ts";
import * as HistorySync from "./history/HistorySync.ts";
import * as StateLogs from "./history/StateLogs.ts";
import * as ConnectRoutes from "./http/connectRoutes.ts";
import * as GitHubEventRoute from "./http/githubEventRoute.ts";
import * as Routes from "./http/routes.ts";
import * as AppRoute from "./http/appRoute.ts";
import * as WebApp from "./web/WebApp.ts";
import * as Mcp from "./mcp/route.ts";
import * as Inbox from "./inbox/Inbox.ts";
import * as InboxState from "./inbox/InboxState.ts";
import * as RuleFixes from "./inbox/RuleFixes.ts";
import * as Ws from "./rpc/ws.ts";
import * as LauncherLogs from "./runners/LauncherLogs.ts";
import * as QueueConfig from "./runners/QueueConfig.ts";
import * as PoolScopes from "./runners/PoolScopes.ts";
import * as RunnerQueue from "./runners/RunnerQueue.ts";
import * as RunnerQueueEvents from "./runners/RunnerQueueEvents.ts";
import * as RunnersExplained from "./runners/RunnersExplained.ts";
import * as DailyHealth from "./runners/DailyHealth.ts";
import * as RunnerRestarts from "./runners/RunnerRestarts.ts";
import * as RunnerState from "./runners/RunnerState.ts";
import * as ToolReleases from "./runners/ToolReleases.ts";
import * as ClaudeAdapter from "./threads/provider/ClaudeAdapter.ts";
import * as CodexAdapter from "./threads/provider/CodexAdapter.ts";
import * as LocalAdapter from "./threads/provider/LocalAdapter.ts";
import * as LocalModels from "./localModels/LocalModels.ts";
import type { CodexProviderAdapter, ProviderAdapter } from "./threads/provider/ProviderAdapter.ts";
import * as Monitors from "./monitors/Monitors.ts";
import * as Proposals from "./proposals/Proposals.ts";
import * as Reproduces from "./reproduce/Reproduces.ts";
import * as PullChecks from "./reviews/PullChecks.ts";
import * as ReviewRuns from "./reviews/ReviewRuns.ts";
import * as ReviewPackages from "./reviews/packages/ReviewPackages.ts";
import * as Reviews from "./reviews/Reviews.ts";
import * as MoveCi from "./moveCi/MoveCi.ts";
import * as PostingCredential from "./reviews/PostingCredential.ts";
import * as ReviewMemory from "./reviews/ReviewMemory.ts";
import * as ReviewLinks from "./reviews/links/ReviewLinks.ts";
import * as ReviewPause from "./reviews/ReviewPause.ts";
import * as ReviewStatus from "./reviews/ReviewStatus.ts";
import * as PullSummaries from "./reviews/PullSummaries.ts";
import * as ReviewReplies from "./reviews/ReviewReplies.ts";
import * as ReviewAnswers from "./reviews/ReviewAnswers.ts";
import * as ReviewStore from "./reviews/ReviewStore.ts";
import * as ReviewWatch from "./reviews/ReviewWatch.ts";
import * as UpSocket from "./reproduce/UpSocket.ts";
import * as Threads from "./threads/Threads.ts";
import * as AccountStore from "./accounts/AccountStore.ts";
import * as Providers from "./accounts/Providers.ts";
import * as Drivers from "./threads/provider/Drivers.ts";
import packageJson from "../package.json" with { type: "json" };
import { githubReleases, type ReleaseSource } from "./update/download.ts";
import { releaseRepository } from "./update/releaseRepository.ts";
import * as ServerUpdate from "./update/ServerUpdate.ts";
import { builtInReleaseKeys } from "./update/supervisor/releaseKeys.ts";
import type { ReleaseKey } from "./update/supervisor/signature.ts";
import * as Supervision from "./update/Supervision.ts";

export type ServeOptions = { readonly host: string; readonly port: number; readonly stateDir: string; readonly label?: string; readonly noAnnounce?: boolean };

// Which agent provider threads use. Tests swap in a scripted one.
type Provider = Layer.Layer<ProviderAdapter, never, ServerPaths.ServerPaths>;
// Codex's. `serve` always runs it; a test leaves it out unless it needs Codex.
type CodexProvider = Layer.Layer<CodexProviderAdapter, never, ServerPaths.ServerPaths>;

// Where updates come from and who carries them out. Tests swap in a local release server and a
// stand-in supervisor; a release uses its own repository and the supervisor that started it.
export type UpdateWiring = { readonly source: ReleaseSource | null; readonly keys: ReadonlyArray<ReleaseKey>; readonly supervision: Layer.Layer<Supervision.Supervision> };
const releaseUpdates: UpdateWiring = { source: releaseRepository === null ? null : githubReleases(releaseRepository), keys: builtInReleaseKeys, supervision: Supervision.layer };

type ServicesInput = {
  stateDir: string;
  host: string;
  port: number;
  tunnelPort?: number | null | undefined;
  label?: string | undefined;
  provider?: Provider | undefined;
  codex?: CodexProvider | undefined;
  // Only tests replace where the queue poll sends requests and reads its token.
  queue?: Layer.Layer<QueueConfig.QueueConfig> | undefined;
  updates?: UpdateWiring | undefined;
  // Only `serve` announces on the network; everything else gets the quiet stand-in unless it passes one.
  announce?: Announcement.AnnounceWiring | undefined;
  // Where looking for local model servers goes, for tests and the fixture server; their usual ports otherwise.
  localPorts?: LocalModels.Ports | undefined;
  // The app's files at `/`: `runnerbox.js`'s own, or a test's.
  webApp?: Layer.Layer<WebApp.WebApp> | undefined;
};

// Every service, shared by the RPC socket and MCP. Built outside `HttpRouter.serve` so all routes
// see the same instances.
export const layerServices = (input: ServicesInput) => Layer.mergeAll(Monitors.layer, Layer.mergeAll(ReviewWatch.layer.pipe(Layer.provide(ReviewAnswers.layer)), RunnerQueueEvents.layer).pipe(Layer.provideMerge(GitHubEvents.layer.pipe(Layer.provideMerge(GitHubEventSubscriptions.layer)))), RuleFixes.layer, FlakyTests.layer, AlertDelivery.layer.pipe(Layer.provideMerge(Alerts.layer))).pipe(Layer.provideMerge(layerCore(input)));

// Everything but the monitor, the GitHub event subscriptions and what reacts to the events, which
// sit on top so a test can run them on a fake clock.
export const layerCore = (input: ServicesInput) =>
  ServerUpdate.layer((input.updates ?? releaseUpdates).source, (input.updates ?? releaseUpdates).keys).pipe(
    // ReviewReplies, what people say back on GitHub, holds the line comments ReviewRuns leaves.
    Layer.provideMerge(Layer.mergeAll(Threads.layer, Providers.layer, ReviewRuns.layer, ReviewPackages.layer, LocalModels.layerWith(input.localPorts)).pipe(Layer.provideMerge(ReviewReplies.layer))),
    // Statuses go out with the credential PostingCredential picks, which needs the link and the sign-in.
    Layer.provideMerge(ReviewStatus.layer.pipe(Layer.provideMerge(PostingCredential.layer), Layer.provideMerge(RelayGitHub.layer))),
    Layer.provideMerge(AccountStore.layer),
    Layer.provideMerge(Drivers.layer),
    Layer.provideMerge(Layer.mergeAll(Reproduces.layer, Attachments.layer, RunnerRestarts.layer)),
    Layer.provide(input.provider ?? ClaudeAdapter.layer),
    // Local models need nothing installed, so every server runs their adapter, tests included.
    Layer.provide(Layer.mergeAll(input.codex ?? Layer.empty, LocalAdapter.layer)),
    Layer.provide(LocalEndpoint.layer(input.host)),
    // The inbox counts the open pull requests a failing check blocks, from the reviews' list.
    // Review memory keeps rules only for repositories with reviews on, so it sits above Reviews, and
    // below the inbox, which leaves out a finding the owner said isn't a problem. Whether reviews
    // wait for the Claude account sits below both the inbox, which tells the owner, and the reviews.
    Layer.provideMerge(Inbox.layer.pipe(Layer.provideMerge(InboxState.layer), Layer.provideMerge(ReviewMemory.layer), Layer.provideMerge(ReviewLinks.layer), Layer.provideMerge(ReviewPause.layer))),
    // The setup check's commands name the runnerbox.js the supervisor runs.
    Layer.provideMerge(MachineSetup.layer.pipe(Layer.provideMerge((input.updates ?? releaseUpdates).supervision))),
    Layer.provideMerge(RegistrarSocket.layer.pipe(Layer.provideMerge(RunnerRegistrar.layer))),
    Layer.provideMerge(Layer.mergeAll(JobHistory.layer, DailyTotals.layer, LauncherLogs.layer, RunnersExplained.layer, DailyHealth.layer, Layer.mergeAll(Reviews.layer.pipe(Layer.provide(PullChecks.layer)), MoveCi.layer, JobLogs.layer, Reruns.layer, RunnerQueue.layer, HistorySync.layer).pipe(Layer.provideMerge(GitHub.layer), Layer.provideMerge(GitHubSignIn.layer)), ReviewBot.layer)),
    // Turning reviews on through Connect reads the link's approved accounts, so it sits below Reviews.
    Layer.provideMerge(LinkWatch.layer.pipe(Layer.provideMerge(CloudLink.layer))),
    // Below the inbox, which shows the fix a rule proposed for an item.
    Layer.provideMerge(Proposals.layer.pipe(Layer.provideMerge(UpSocket.layer))),
    Layer.provideMerge(Layer.mergeAll(StateLogs.layer, RunnerState.layer, ReviewStore.layer, PullSummaries.layer, PoolScopes.layer)),
    Layer.provideMerge(ToolReleases.layer.pipe(Layer.provideMerge(input.queue ?? QueueConfig.layer))),
    Layer.provideMerge(Layer.mergeAll(input.webApp ?? WebApp.layer, AuthStore.layer, EnvironmentIdentity.layer(input.label), Announcement.layer(input.announce ?? Announcement.quietWiring))),
    Layer.provideMerge(ServerPaths.layer(input.stateDir)),
    Layer.provideMerge(ListeningPorts.layer({ port: input.port, tunnelPort: input.tunnelPort ?? null })),
    Layer.provideMerge(NodeServices.layer),
  );

// What each listener serves. The loopback one serves everything. The tunnel one, which only
// `cloudflared` points at, serves the relay's Connect requests and forwarded GitHub events, what a
// Connect session needs, and nothing that takes a CLI pairing code, an app session or an MCP token.
const layerLocalRoutes = (without: ReadonlyArray<RpcMethod>) => Layer.mergeAll(Routes.layer("local"), Ws.layer("local", without), Mcp.layer, AppRoute.layer);
const layerTunnelRoutes = (without: ReadonlyArray<RpcMethod>) => Layer.mergeAll(Routes.layer("tunnel"), ConnectRoutes.layer, GitHubEventRoute.layer, Ws.layer("tunnel", without));
const serveOptions = { disableLogger: true, disableListenLog: true } as const;

// No client message is anywhere near this: attachments arrive in chunks of 512 KB. `ws` would
// otherwise take one of up to 100 MB from any socket with a ticket.
const MAX_SOCKET_MESSAGE_BYTES = 4 * 1024 * 1024;

const listener = (host: string, port: number) =>
  // Open sockets would hold a graceful shutdown open, and nothing here has work to finish.
  NodeHttpServer.layer(createServer, { host, port, gracefulShutdownTimeout: "1 second", websocket: { maxPayload: MAX_SOCKET_MESSAGE_BYTES } });

// Serves `routes` on a listener and records the port it bound, which is the system's choice when
// asked for 0.
const serveOn = <E, R>(routes: Layer.Layer<never, E, R>, host: string, port: number, which: "local" | "tunnel") =>
  Layer.merge(
    HttpRouter.serve(routes, serveOptions),
    Layer.effectDiscard(
      Effect.gen(function* () {
        const { address } = yield* HttpServer.HttpServer;
        const ports = yield* ListeningPorts.ListeningPorts;
        if ("port" in address) yield* Deferred.succeed(ports[which], address.port);
        yield* Deferred.succeed(ports.bound[which], undefined);
      }),
    ),
  ).pipe(Layer.provide(listener(host, port)));

// Both listeners. The tunnel listener always binds loopback, and only exists when linked.
const layerListeners = (input: { host: string; port: number; tunnelPort: number | null; withoutMethods?: ReadonlyArray<RpcMethod> | undefined }) =>
  Layer.mergeAll(
    serveOn(layerLocalRoutes(input.withoutMethods ?? []), input.host, input.port, "local"),
    input.tunnelPort === null ? Layer.empty : serveOn(layerTunnelRoutes(input.withoutMethods ?? []), "127.0.0.1", input.tunnelPort, "tunnel"),
  );

// The listeners over the shared services, exposing the services so tests can mint codes on the
// same instance.
// `withoutMethods` serves the RPC as a build older than those methods would, for tests and the fake server.
export const layerApp = (input: {
  host: string;
  port: number;
  tunnelPort: number | null;
  stateDir: string;
  label?: string;
  provider?: Provider;
  codex?: CodexProvider;
  withoutMethods?: ReadonlyArray<RpcMethod>;
  queue?: Layer.Layer<QueueConfig.QueueConfig>;
  updates?: UpdateWiring;
  announce?: Announcement.AnnounceWiring;
  localPorts?: LocalModels.Ports;
  webApp?: Layer.Layer<WebApp.WebApp>;
}) =>
  layerListeners(input).pipe(Layer.provideMerge(layerServices(input)));

// `serve`: the listeners, with the tunnel one on the port the link chose, and for a linked
// environment its connector, all over one set of services. `announce` runs over the same ones,
// so the environment's identity is read or made once.
export const layerServer = <E>({ host, port, stateDir, label, noAnnounce }: ServeOptions, announce: Effect.Effect<void, E, AuthStore.AuthStore | EnvironmentIdentity.EnvironmentIdentity>) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const link = yield* CloudLink.CloudLink;
      const state = yield* link.state.pipe(Effect.orElseSucceed(() => null));
      const tunnelPort = state?.tunnelPort ?? null;
      return Layer.mergeAll(layerListeners({ host, port, tunnelPort }), Connector.layer, layerReady(tunnelPort !== null), Layer.effectDiscard(announce));
    }),
  ).pipe(Layer.provide(layerServices({ stateDir, host, port, label, codex: CodexAdapter.layer, announce: Announcement.serveWiring(noAnnounce === true) })));

// Tells the supervisor once every listener this server opens is accepting, which is what puts a
// new version in place after an update.
export const layerReady = (tunnel: boolean) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const { bound } = yield* ListeningPorts.ListeningPorts;
      yield* Deferred.await(bound.local);
      if (tunnel) yield* Deferred.await(bound.tunnel);
      yield* (yield* Supervision.Supervision).ready(packageJson.version);
    }).pipe(Effect.forkScoped),
  );
