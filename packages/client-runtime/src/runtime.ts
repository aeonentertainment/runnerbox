import { refusalCode } from "@runnerbox/connect/relay";
import { type AuthScope, heldScopes, type LinkedEnvironment } from "@runnerbox/contracts";
import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import { createStore } from "zustand/vanilla";
import type { ClientPlatform, Route, SavedEnvironment, SshRoute } from "./environments.ts";
import { ConnectionError, fetchProvenDescriptor, pairWithCode, type ProveRequest } from "./http.ts";
import { isConnectRouteThrough, linkOrganization } from "./linkOwner.ts";
import { pinConflict } from "./pinConflict.ts";
import { orderedRoutes } from "./routeOrder.ts";
import { isSshHost } from "./sshHost.ts";
import { openSession, type RunnerboxClient } from "./session.ts";

// `scopes` are what the session holds, as its server says: over Connect, only what a key-bound
// session is granted, whatever was paired. While reconnecting, the last session's stay until the
// next one answers, so controls don't come and go with the socket.
type HeldScopes = { readonly scopes?: ReadonlyArray<AuthScope> };
export type ConnectionState =
  | ({ readonly status: "connecting"; readonly attempt: number } & HeldScopes)
  // `baseUrl` is the address the server answers HTTP at from this machine.
  | { readonly status: "connected"; readonly client: RunnerboxClient; readonly since: number; readonly route: Route; readonly baseUrl: string; readonly scopes: ReadonlyArray<AuthScope> }
  | ({ readonly status: "disconnected"; readonly reason: ConnectionError["reason"]; readonly message: string; readonly retryAt: number | null } & HeldScopes);

// What a pairing has seen so far, for a screen that shows only what happened: the code came back
// over SSH, then the server answered and proved its key. Past `found` the code is being spent, so a
// pairing can no longer be cancelled.
export type PairProgress = { readonly step: "code" } | { readonly step: "found"; readonly serverVersion: string };
// `signal` cancels a pairing until it reports `found`; after that it runs to the end.
export type PairWatch = { readonly onProgress?: (progress: PairProgress) => void; readonly signal?: AbortSignal };

export type ClientState = {
  readonly loaded: boolean;
  readonly environments: ReadonlyArray<SavedEnvironment>;
  readonly connections: Readonly<Record<string, ConnectionState>>;
  // Why the platform's catalog can't be read and written, as its last look found, or null.
  readonly catalogProblem: string | null;
};

// Seconds before each retry: quick at first, then every 15 seconds while the server stays away.
const BACKOFF_SECONDS = [1, 2, 5, 10, 15];
// These won't fix themselves by retrying the same route, so it waits for the user.
const FINAL: ReadonlySet<ConnectionError["reason"]> = new Set(["unauthorized", "pairing_ended", "pairing_lost", "incompatible", "wrong_environment", "server_unproven", "membership_ended", "link_gone"]);

// Relay refusals no retry changes: an organization's link to someone no longer in it, and a link
// the relay doesn't hold for this person, such as one an admin removed.
const FINAL_REFUSALS: ReadonlyMap<string, ConnectionError["reason"]> = new Map([
  ["not_a_member", "membership_ended"],
  ["environment_link_not_found", "link_gone"],
]);
const refused = (cause: unknown) => new ConnectionError({ reason: FINAL_REFUSALS.get(refusalCode(cause) ?? "") ?? "relay_refused", cause });

// `promise`, or a rejection as soon as `signal` aborts.
const untilAborted = <A>(promise: Promise<A>, signal: AbortSignal | undefined) =>
  signal === undefined
    ? promise
    : new Promise<A>((resolve, reject) => {
        const abort = () => reject(signal.reason);
        if (signal.aborted) return abort();
        signal.addEventListener("abort", abort, { once: true });
        promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
      });

const asConnectionError = (error: unknown) =>
  error instanceof ConnectionError ? error : new ConnectionError({ reason: "unreachable", cause: error });

// Saved environments and one live connection to each. Reconnects on its own with backoff. Before
// sending a token or credential it has the server sign a fresh nonce with the key pinned at
// pairing, or the one the relay pinned at link, so a reused address answered by another machine
// gets none. An environment saved before
// keys were pinned sends its token once on trust, and pins the key if the server accepts it.
export function createClientRuntime(platform: ClientPlatform) {
  const store = createStore<ClientState>(() => ({ loaded: false, environments: [], connections: {}, catalogProblem: null }));
  const loops = new Map<string, Fiber.Fiber<unknown, unknown>>();

  // A loop can outlive its environment by a step, as when another tab forgot it, so a forgotten
  // one never gets a connection back.
  const setConnection = (environmentId: string, state: ConnectionState) =>
    store.setState((current) =>
      current.environments.some((saved) => saved.environmentId === environmentId) ? { connections: { ...current.connections, [environmentId]: state } } : current,
    );
  const lastScopes = (environmentId: string): HeldScopes => {
    const scopes = store.getState().connections[environmentId]?.scopes;
    return scopes === undefined ? {} : { scopes };
  };

  const tunnel = (route: SshRoute) =>
    platform.ssh
      ? Effect.tryPromise({ try: () => platform.ssh!.openTunnel(route), catch: (cause) => new ConnectionError({ reason: "tunnel_failed", cause }) })
      : Effect.fail(new ConnectionError({ reason: "tunnel_failed", cause: new Error("SSH routes need the desktop app") }));

  const baseUrlFor = (route: Exclude<Route, { kind: "connect" }>) =>
    route.kind === "direct" ? Effect.succeed(route.url) : tunnel(route).pipe(Effect.map(({ baseUrl }) => baseUrl));

  // The address to use, and how to get a session there once the server has proven itself. Over
  // Connect that's a fresh session: a new proof key, a credential from the relay bound to it, and a
  // pairing that proves the key.
  const reach = (environment: SavedEnvironment, route: Route) =>
    Effect.gen(function* () {
      if (route.kind !== "connect") {
        const { token, proofKeyId } = environment;
        const keys = platform.pairingKeys;
        if (token === null || (proofKeyId !== undefined && keys === undefined)) return yield* new ConnectionError({ reason: "unauthorized" });
        // A key the platform can't sign with, such as one its storage lost, won't come back by retrying.
        const prove: ProveRequest | undefined =
          proofKeyId === undefined || keys === undefined
            ? undefined
            : (request) => keys.prove(proofKeyId, request).catch((cause: unknown) => Promise.reject(new ConnectionError({ reason: "pairing_lost", cause })));
        // Read as the server reads it, for a server too old to say what the session holds.
        const session: { token: string; prove: ProveRequest | undefined; scopes: ReadonlyArray<AuthScope> } = { token, prove, scopes: heldScopes(environment.scopes, false) };
        return { baseUrl: yield* baseUrlFor(route), authenticate: Effect.succeed(session) };
      }
      const connect = platform.connect;
      if (!connect) return yield* new ConnectionError({ reason: "relay_refused", cause: new Error("Connect routes need the desktop app") });
      const key = yield* Effect.tryPromise({ try: () => connect.createProofKey(), catch: (cause) => new ConnectionError({ reason: "relay_refused", cause }) });
      const prove: ProveRequest = (request) => connect.prove(key.keyId, request);
      const granted = yield* Effect.tryPromise({
        try: () => connect.requestCredential(environment.environmentId, key.thumbprint, route.owner),
        catch: refused,
      });
      const authenticate = pairWithCode(granted.httpBaseUrl, granted.credential, "connect", prove).pipe(Effect.map((paired) => ({ token: paired.token, prove, scopes: paired.scopes })));
      return { baseUrl: granted.httpBaseUrl, authenticate };
    });

  // Pins the key an environment's server proved, on the environment as it is now: proving it took a
  // round trip, during which it may have been changed, forgotten or paired again. A forgotten one
  // stays so, and a pin is never replaced. Gives the environment's pin as it now stands, or nothing
  // once it's gone, which the caller goes by rather than its own proof. A new pin is kept in memory
  // even if saving fails, as it is without a keychain, and the next start pins it again; a catalog
  // that refuses it because the environment was forgotten elsewhere has dropped it here already.
  const pin = (environmentId: string, serverPublicKey: string) =>
    Effect.promise(async (): Promise<string | undefined> => {
      const current = () => store.getState().environments.find((saved) => saved.environmentId === environmentId);
      const before = current();
      if (before === undefined || before.serverPublicKey !== undefined) return before?.serverPublicKey;
      await platform.catalog.save({ ...before, serverPublicKey }).catch(() => undefined);
      store.setState((state) => ({ environments: state.environments.map((saved) => (saved.environmentId === environmentId && saved.serverPublicKey === undefined ? { ...saved, serverPublicKey } : saved)) }));
      return current()?.serverPublicKey;
    });

  // Walks the routes in order and keeps the first that connects. A route that fails for good, such
  // as an organization's the person left, is retired in `retired` and skipped from then on, so it
  // can't hold up the others. The walk fails for good only when every route has, with the reason
  // of the first in order, the one the person would most expect; until then it fails as the last
  // route that may yet work did. An incompatible server at an address or over SSH stops the walk at
  // once. Over Connect it costs only its own route: the relay names the host, and a proved key on
  // the descriptor doesn't bind what that host answers next.
  const connectOnce = (saved: SavedEnvironment, retired: Map<string, ConnectionError>) =>
    Effect.gen(function* () {
      // The latest copy, which has the key once an earlier attempt pinned it.
      const environment = store.getState().environments.find((current) => current.environmentId === saved.environmentId) ?? saved;
      const routes = orderedRoutes(environment.routes);
      let retrying: ConnectionError | null = null;
      for (const route of routes) {
        const key = JSON.stringify(route);
        if (retired.has(key)) continue;
        const attempt = yield* Effect.exit(
          Effect.scoped(
            Effect.gen(function* () {
              const { baseUrl, authenticate } = yield* reach(environment, route);
              const { publicKey } = yield* fetchProvenDescriptor(baseUrl, environment);
              const { token, prove, scopes: paired } = yield* authenticate;
              const { client, closed, scopes } = yield* openSession(baseUrl, token, prove);
              // The server accepted the session, so the key it proved is this environment's, unless
              // the environment was pinned to another meanwhile, as by pairing it again, or forgotten.
              const pinned = environment.serverPublicKey ?? (yield* pin(environment.environmentId, publicKey));
              if (pinned !== publicKey) return yield* new ConnectionError({ reason: "server_unproven" });
              setConnection(environment.environmentId, { status: "connected", client, since: Date.now(), route, baseUrl, scopes: scopes ?? paired });
              yield* closed;
            }),
          ),
        );
        // A session that ran and then closed ends the walk; the loop starts it again from the top.
        if (Exit.isSuccess(attempt)) return yield* new ConnectionError({ reason: "unreachable" });
        const refusedHere = asConnectionError(Cause.squash(attempt.cause));
        // A key-bound pairing the server stops accepting was revoked or went 30 days unused.
        const failed = refusedHere.reason === "unauthorized" && route.kind !== "connect" && environment.proofKeyId !== undefined ? new ConnectionError({ reason: "pairing_ended" }) : refusedHere;
        if (failed.reason === "incompatible" && route.kind !== "connect") return yield* failed;
        if (FINAL.has(failed.reason)) retired.set(key, failed);
        else retrying = failed;
      }
      if (retrying !== null) return yield* retrying;
      const first = routes.map((route) => retired.get(JSON.stringify(route))).find((error) => error !== undefined);
      return yield* first ?? new ConnectionError({ reason: "unreachable" });
    });

  // Runs until the environment's routes have all failed for good. Its routes retired along the way
  // stay retired until it starts again: Retry now, a save or the app's next start.
  const loop = (environment: SavedEnvironment) =>
    Effect.gen(function* () {
      const retired = new Map<string, ConnectionError>();
      for (let attempt = 0; ; attempt++) {
        setConnection(environment.environmentId, { status: "connecting", attempt, ...lastScopes(environment.environmentId) });
        const exit = yield* Effect.exit(connectOnce(environment, retired));
        // A session that ends without an error is a dropped socket.
        const error = Exit.isFailure(exit) ? asConnectionError(Cause.squash(exit.cause)) : new ConnectionError({ reason: "unreachable" });
        // A session that was up starts the backoff over.
        if (store.getState().connections[environment.environmentId]?.status === "connected") attempt = 0;
        const final = FINAL.has(error.reason);
        const delay = BACKOFF_SECONDS[Math.min(attempt, BACKOFF_SECONDS.length - 1)]!;
        setConnection(environment.environmentId, {
          status: "disconnected",
          reason: error.reason,
          message: error.message,
          retryAt: final ? null : Date.now() + delay * 1000,
          ...lastScopes(environment.environmentId),
        });
        if (final) return;
        yield* Effect.sleep(Duration.seconds(delay));
      }
    });

  const start = (environment: SavedEnvironment) => {
    const running = loops.get(environment.environmentId);
    if (running) Effect.runFork(Fiber.interrupt(running));
    loops.set(environment.environmentId, Effect.runFork(loop(environment)));
  };

  const stop = (environmentId: string) => {
    const running = loops.get(environmentId);
    loops.delete(environmentId);
    if (running) Effect.runFork(Fiber.interrupt(running));
  };

  const save = async (environment: SavedEnvironment) => {
    await platform.catalog.save(environment);
    store.setState((current) => ({
      environments: [...current.environments.filter((saved) => saved.environmentId !== environment.environmentId), environment],
    }));
    start(environment);
    return environment;
  };

  // Stops using an environment and takes it off the list, leaving the catalog to the caller.
  const drop = (environmentId: string) => {
    stop(environmentId);
    store.setState((current) => {
      const { [environmentId]: _removed, ...connections } = current.connections;
      return { environments: current.environments.filter((saved) => saved.environmentId !== environmentId), connections };
    });
  };

  // Looks at whether the catalog can be read and written, and keeps the answer for the UI.
  const lookAtCatalog = async () => {
    const problem = (await platform.catalog.problem?.().catch((error: unknown) => (error instanceof Error ? error.message : String(error)))) ?? null;
    store.setState({ catalogProblem: problem });
    return problem;
  };

  // The catalog's change comes first: one it refuses leaves the environment listed and connected,
  // and the caller says why.
  const remove = async (environmentId: string) => {
    const environment = store.getState().environments.find((saved) => saved.environmentId === environmentId);
    try {
      await platform.catalog.remove(environmentId);
    } catch (error) {
      await lookAtCatalog();
      throw error;
    }
    stop(environmentId);
    for (const route of environment?.routes ?? []) if (route.kind === "ssh") await platform.ssh?.closeTunnel(route);
    drop(environmentId);
  };

  // Moves an unreadable catalog aside, so the list starts empty, and lists it again, so nothing
  // stays connected that the catalog doesn't have. Gives where the file went.
  const setAsideCatalog = async () => {
    if (platform.catalog.setAside === undefined) throw new Error("This app keeps no catalog file to set aside.");
    const movedTo = await platform.catalog.setAside();
    const kept = new Set((await platform.catalog.list()).map((saved) => saved.environmentId));
    for (const saved of store.getState().environments) if (!kept.has(saved.environmentId)) drop(saved.environmentId);
    await lookAtCatalog();
    return movedTo;
  };

  // A saved environment with an address or SSH route and no pin, as one paired before keys were
  // pinned, gets the key its server proves over the first of those that answers within 10 seconds.
  // Connect-only ones are left as they are; one none of whose routes answers can't be confirmed.
  const confirmPin = async (environment: SavedEnvironment) => {
    const own = orderedRoutes(environment.routes).filter((route) => route.kind !== "connect");
    if (environment.serverPublicKey !== undefined || own.length === 0) return;
    for (const route of own) {
      const proving = Effect.flatMap(baseUrlFor(route), (baseUrl) => fetchProvenDescriptor(baseUrl, environment));
      const proven = await Effect.runPromise(proving.pipe(Effect.timeout(Duration.seconds(10)), Effect.option));
      if (proven._tag === "None") continue;
      // What it pins, or a pin set meanwhile, is what the caller reads back from the store.
      await Effect.runPromise(pin(environment.environmentId, proven.value.publicKey));
      return;
    }
    throw new ConnectionError({ reason: "key_unconfirmed" });
  };

  // Reaching the server and having it prove its key can be cancelled; spending the code can't, so a
  // spent code is never left with a session nobody keeps.
  // A pairing over SSH that ends with nothing saved, cancelled or failed, closes the forward it
  // opened, unless a saved environment reaches its server through the same one.
  // A forward that says the machine proved the key known for another name saves the route under it.
  // Desktop main lists such a forward under both names, and a close drops one listing, ending the
  // forward once none is left: so each listing no saved route uses goes, and a forward the saved
  // route shares stays while one that was this pairing's own ends.
  const pair = async (route: Exclude<Route, { kind: "connect" }>, code: string, label: string, watch: PairWatch = {}) => {
    const listed: SshRoute[] = route.kind === "ssh" ? [route] : [];
    const reached = Effect.gen(function* () {
      const opened = route.kind === "direct" ? { baseUrl: route.url } : yield* tunnel(route);
      const saveAs = route.kind === "ssh" && "host" in opened && opened.host !== undefined && isSshHost(opened.host) ? { ...route, host: opened.host } : route;
      if (saveAs.kind === "ssh" && saveAs !== route) listed.push(saveAs);
      return { baseUrl: opened.baseUrl, saveAs, descriptor: yield* fetchProvenDescriptor(opened.baseUrl) };
    });
    const unlist = async () => {
      for (const each of listed) if (!forwardInUse(each)) await platform.ssh?.closeTunnel(each).catch(() => undefined);
    };
    try {
      const { baseUrl, saveAs, descriptor } = await Effect.runPromise(reached, { signal: watch.signal });
      watch.onProgress?.({ step: "found", serverVersion: descriptor.serverVersion });
      const saved = await Effect.runPromise(spend(saveAs, baseUrl, descriptor, code, label)).then(save);
      if (saveAs !== route) await unlist();
      return saved;
    } catch (failure) {
      await unlist();
      throw failure;
    }
  };

  // A code fetched over SSH, numbered so a cancel can name it to the platform, which then stops its
  // ssh. One cancelled before it starts never starts; a cancel after it ends is never sent.
  let fetches = 0;
  const fetchCode = (route: SshRoute, signal: AbortSignal | undefined) => {
    if (signal?.aborted) return Promise.reject(signal.reason);
    const fetchId = ++fetches;
    const cancel = () => void platform.ssh!.cancelPairingCode?.(fetchId).catch(() => undefined);
    signal?.addEventListener("abort", cancel, { once: true });
    return untilAborted(platform.ssh!.fetchPairingCode(route, fetchId), signal).finally(() => signal?.removeEventListener("abort", cancel));
  };

  // Whether a saved environment's SSH route uses the forward `route` opens: the same host and ports.
  const forwardInUse = (route: SshRoute) =>
    store.getState().environments.some((environment) =>
      environment.routes.some((saved) => saved.kind === "ssh" && saved.host === route.host && saved.sshPort === route.sshPort && saved.remotePort === route.remotePort),
    );

  // From a proven descriptor to a saved environment, spending the code.
  const spend = (route: Exclude<Route, { kind: "connect" }>, baseUrl: string, descriptor: Effect.Success<ReturnType<typeof fetchProvenDescriptor>>, code: string, label: string) =>
    Effect.gen(function* () {
      // A server can name any environment ID, so pairing never replaces a saved one: forgetting it
      // first is the way to pair it again.
      // One saved with another key is a second machine claiming its identity, not the same one again.
      const saved = store.getState().environments.find((environment) => environment.environmentId === descriptor.environmentId);
      if (saved !== undefined) return yield* new ConnectionError({ reason: pinConflict(saved, { environmentPublicKey: descriptor.publicKey }) ? "pin_conflict" : "already_paired" });
      // Checked before the code is spent, so a pairing that can't be saved leaves no session behind.
      const canSave = yield* Effect.promise(() => platform.catalog.canSaveTokens?.() ?? Promise.resolve(true));
      if (!canSave) return yield* new ConnectionError({ reason: platform.pairingKeys === undefined ? "no_keychain" : "no_storage" });
      if ((yield* Effect.promise(lookAtCatalog)) !== null) return yield* new ConnectionError({ reason: "catalog_unusable" });
      // Where the session must be bound to a key, a server that can't bind one is refused before
      // the code is spent, and a session that comes back unbound isn't kept.
      const keys = platform.pairingKeys;
      if (keys !== undefined && descriptor.pairsKeyBound !== true) return yield* new ConnectionError({ reason: "pairing_unbound" });
      const key = keys === undefined ? undefined : yield* Effect.tryPromise({ try: () => keys.create(), catch: (cause) => new ConnectionError({ reason: "key_failed", cause }) });
      const prove: ProveRequest | undefined = key === undefined || keys === undefined ? undefined : (request) => keys.prove(key.keyId, request);
      const paired = yield* pairWithCode(baseUrl, code, label, prove);
      if (key !== undefined && paired.proofBound !== true) return yield* new ConnectionError({ reason: "pairing_unbound" });
      // The session must be for the environment that answered, not another it names.
      if (paired.environmentId !== descriptor.environmentId) return yield* new ConnectionError({ reason: "wrong_environment" });
      return {
        environmentId: paired.environmentId,
        label: descriptor.label,
        routes: [route],
        token: paired.token,
        scopes: paired.scopes,
        pairedAt: new Date().toISOString(),
        serverPublicKey: descriptor.publicKey,
        ...(key === undefined ? {} : { proofKeyId: key.keyId }),
      } satisfies SavedEnvironment;
    });

  return {
    store,
    canUseSsh: platform.ssh !== undefined,
    sshConfigHosts: platform.ssh?.configHosts,
    browseNetwork: platform.ssh?.browseNetwork,
    localNetwork: platform.localNetwork,
    connect: platform.connect,

    // Adds a Connect route through `linked`'s owner to an environment, after any routes it already
    // has, or saves a new environment reachable only through Connect. The machine's ID is the key,
    // so a machine linked under two owners is one environment with a route through each. The key
    // the relay pinned at link becomes the environment's pin unless it already has one, so the
    // server at every route's tunnel must prove that one key before a credential reaches it. A pin
    // that differs from the relay's is refused outright (`pinConflict`). A saved environment with
    // its own routes and no pin yet first proves its key over them, so the relay's never stands in
    // for it. An older relay sends no key; the environment then pins the key its first session
    // proves, as a paired one without a pin does, except on a platform that keeps no pins, which
    // would trust whatever answers on every load.
    // Resolves with nothing when the environment was forgotten while its key was being confirmed.
    async addConnectRoute(linked: Pick<LinkedEnvironment, "environmentId" | "label" | "environmentPublicKey" | "owner" | "role">, relayUrl: string): Promise<SavedEnvironment | undefined> {
      const saved = () => store.getState().environments.find((environment) => environment.environmentId === linked.environmentId);
      const found = saved();
      if (found !== undefined) await confirmPin(found);
      // As it is after the wait, which may have changed it, or forgotten it for good.
      const existing = saved();
      if (found !== undefined && existing === undefined) return undefined;
      if (pinConflict(existing, linked)) throw new ConnectionError({ reason: "pin_conflict" });
      const serverPublicKey = existing?.serverPublicKey ?? linked.environmentPublicKey;
      if (serverPublicKey === undefined && platform.connect?.requiresRelayPin) throw new ConnectionError({ reason: "relay_unpinned" });
      const pinned = serverPublicKey === undefined ? {} : { serverPublicKey };
      const organization = linkOrganization(linked);
      if (existing?.routes.some((other) => isConnectRouteThrough(other, organization))) {
        // Already reachable through this link; it takes the relay's key only if it has no pin yet.
        return existing.serverPublicKey === undefined && serverPublicKey !== undefined ? save({ ...existing, ...pinned }) : existing;
      }
      const listedAs = organization === undefined ? {} : { owner: organization, ...(linked.role === undefined ? {} : { role: linked.role }) };
      const route: Route = { kind: "connect", relayUrl, ...listedAs };
      return save(
        existing
          ? { ...existing, ...pinned, routes: [...existing.routes, route] }
          : { environmentId: linked.environmentId, label: linked.label, routes: [route], token: null, scopes: ["history:read", "runners:read"], pairedAt: new Date().toISOString(), ...pinned },
      );
    },

    // On a platform that follows the relay's list, takes out the Connect routes through `relayUrl`
    // that `listed` no longer holds, as after an admin removed the machine, and any environment
    // left with no route. An organization's route stays while the list says organizations couldn't
    // be read. A change that fails to save doesn't stop the rest; the first failure is thrown after.
    async forgetUnlisted(listed: { readonly environments: ReadonlyArray<LinkedEnvironment>; readonly organizationsUnavailable: boolean }, relayUrl: string) {
      if (!platform.connect?.followsRelayList) return;
      const stillListed = (environmentId: string, route: Route) =>
        route.kind !== "connect" ||
        route.relayUrl !== relayUrl ||
        (route.owner !== undefined && listed.organizationsUnavailable) ||
        listed.environments.some((linked) => linked.environmentId === environmentId && isConnectRouteThrough(route, linkOrganization(linked)));
      const failed: unknown[] = [];
      for (const { environmentId } of store.getState().environments) {
        // As it is now: an earlier change's save took a while, during which it may have changed.
        const environment = store.getState().environments.find((saved) => saved.environmentId === environmentId);
        if (environment === undefined) continue;
        const routes = environment.routes.filter((route) => stillListed(environmentId, route));
        if (routes.length === environment.routes.length) continue;
        await (routes.length === 0 ? remove(environmentId) : save({ ...environment, routes })).catch((error: unknown) => void failed.push(error));
      }
      if (failed.length > 0) throw failed[0];
    },

    async load() {
      const environments = await platform.catalog.list();
      store.setState({ loaded: true, environments });
      environments.forEach(start);
      platform.catalog.onForgotten?.(drop);
      await lookAtCatalog();
    },

    pairDirect: (url: string, code: string, label: string, watch?: PairWatch) => pair({ kind: "direct", url }, code, label, watch),

    // With no code, fetches one by running the server's `pair` command over SSH. A cancel while ssh
    // runs stops the wait, and the platform's ssh with it where it can.
    async pairSsh(route: SshRoute, code: string | null, label: string, watch: PairWatch = {}) {
      const fetched = code ?? (await fetchCode(route, watch.signal)).code;
      if (code === null) watch.onProgress?.({ step: "code" });
      return pair(route, fetched, label, watch);
    },

    // Whether a runnerbox server answers at `url` within `timeoutMs`, asked without any credential:
    // its version once it has proved its key, or null. Nothing is saved or sent but the nonce.
    async lookFor(url: string, timeoutMs: number) {
      const found = await Effect.runPromise(fetchProvenDescriptor(url).pipe(Effect.timeout(Duration.millis(timeoutMs)), Effect.option));
      return found._tag === "Some" ? { serverVersion: found.value.serverVersion } : null;
    },

    remove,
    canSetAsideCatalog: platform.catalog.setAside !== undefined,
    setAsideCatalog,

    reconnect(environmentId: string) {
      const environment = store.getState().environments.find((saved) => saved.environmentId === environmentId);
      if (environment) start(environment);
    },

    // Runs one call on an environment's live connection.
    run<A, E>(environmentId: string, call: (client: RunnerboxClient) => Effect.Effect<A, E>) {
      const connection = store.getState().connections[environmentId];
      if (connection?.status !== "connected") return Promise.reject(new ConnectionError({ reason: "unreachable" }));
      return Effect.runPromise(call(connection.client));
    },

    // Follows a stream on an environment's live connection until the returned function is called.
    follow<A, E>(environmentId: string, open: (client: RunnerboxClient) => Stream.Stream<A, E>, onValue: (value: A) => void) {
      const connection = store.getState().connections[environmentId];
      if (connection?.status !== "connected") return () => {};
      const fiber = Effect.runFork(Stream.runForEach(open(connection.client), (value) => Effect.sync(() => onValue(value))));
      return () => void Effect.runFork(Fiber.interrupt(fiber));
    },
  };
}

export type ClientRuntime = ReturnType<typeof createClientRuntime>;
