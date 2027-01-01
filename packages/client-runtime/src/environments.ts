import type { RelayClient } from "@runnerbox/connect/relay";
import { type AlertDestinations, AuthScopes, type ConnectResponse, ConnectRole, type LinkUsage, OrgOwner, type OwnersResponse } from "@runnerbox/contracts";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";
import type { UpdateChannel, UpdateState } from "./updates.ts";

// How to reach an environment. A direct route is a URL the client can open. An SSH route asks the
// desktop app to forward the server's loopback port from another machine first.
export const DirectRoute = Schema.Struct({ kind: Schema.Literal("direct"), url: Schema.String });
export const SshRoute = Schema.Struct({
  kind: Schema.Literal("ssh"),
  // A Host from ~/.ssh/config, or user@host.
  host: Schema.String,
  sshPort: Schema.NullOr(Schema.Int),
  remotePort: Schema.Int,
  // How to run the server's CLI on that machine, for fetching a pairing code over SSH.
  serverCommand: Schema.String,
});
// Through a Runnerbox Connect relay: the relay asks the environment for a one-time credential
// bound to a key this client makes, and the client then talks to the environment's tunnel.
// `owner` is the organization whose link it goes through, which the relay checks the person still
// belongs to. Absent means the person's own link, as on every route saved before organizations.
// `role` is the person's role there as the relay listed it when the route was added, which only
// orders the routes; what a session may do is what its server grants. A role this build doesn't
// know, saved by a later one, reads as none rather than costing the environment.
// A release older than organizations reads an organization's route as the person's own: it asks
// the relay for a personal link the person doesn't have, is refused on every retry, and its next
// save drops `owner` and `role` from every saved route. A route of a new kind would be worse: that
// release drops the whole environment, and its next save erases it.
const connectFields = { kind: Schema.Literal("connect"), relayUrl: Schema.String, owner: Schema.optionalKey(OrgOwner) };
const isConnectRole = Schema.is(ConnectRole);
export const ConnectRoute = Schema.Struct({ ...connectFields, role: Schema.optionalKey(Schema.Unknown) }).pipe(
  Schema.decodeTo(
    Schema.Struct({ ...connectFields, role: Schema.optionalKey(ConnectRole) }),
    SchemaTransformation.transform({
      decode: ({ role, ...route }) => (isConnectRole(role) ? { ...route, role } : route),
      encode: (route) => route,
    }),
  ),
);
export const Route = Schema.Union([DirectRoute, SshRoute, ConnectRoute]);
export type SshRoute = typeof SshRoute.Type;
export type Route = typeof Route.Type;

// `routes` is tried in order until one connects. `token` is the session from pairing over a
// direct or SSH route; a Connect route buys a fresh, key-bound session each time instead.
// `serverPublicKey` is the environment's key, pinned at pairing. Environments saved before keys
// were pinned have none until their next connect that the server authenticates. `proofKeyId` names
// the platform's key that `token` is bound to, where pairing binds one (the hosted app).
export const SavedEnvironment = Schema.Struct({
  environmentId: Schema.String,
  label: Schema.String,
  routes: Schema.Array(Route),
  token: Schema.NullOr(Schema.String),
  scopes: AuthScopes,
  pairedAt: Schema.String,
  serverPublicKey: Schema.optional(Schema.String),
  proofKeyId: Schema.optional(Schema.String),
});
export type SavedEnvironment = typeof SavedEnvironment.Type;

// Saved before routes became a list, with one `route`. Read and moved to the new shape.
const LegacySavedEnvironment = Schema.Struct({
  environmentId: Schema.String,
  label: Schema.String,
  route: Schema.Union([DirectRoute, SshRoute]),
  token: Schema.String,
  scopes: AuthScopes,
  pairedAt: Schema.String,
});
const decodeSaved = Schema.decodeUnknownOption(Schema.Union([SavedEnvironment, LegacySavedEnvironment]));

// One stored entry, or undefined when this build can't read it (a later build may have written it).
export function readSavedEnvironment(entry: unknown): SavedEnvironment | undefined {
  const decoded = decodeSaved(entry);
  if (decoded._tag === "None") return undefined;
  const value = decoded.value;
  if ("routes" in value) return value;
  const { route, ...rest } = value;
  return { ...rest, routes: [route] };
}

export function readSavedEnvironments(stored: unknown): SavedEnvironment[] {
  if (!Array.isArray(stored)) return [];
  return stored.flatMap((entry) => readSavedEnvironment(entry) ?? []);
}

// The stored entries other than `environmentId`'s, each exactly as it was stored, for a catalog to
// write back around the one it saves or removes. An entry this build can't read is kept, so going
// back to an older build and forward again loses no environment.
export function storedExcept(stored: unknown, environmentId: string): unknown[] {
  if (!Array.isArray(stored)) return [];
  return stored.filter((entry) => typeof entry !== "object" || entry === null || !("environmentId" in entry) || entry.environmentId !== environmentId);
}

// What the host app provides. The desktop app keeps the catalog in its main process, with tokens
// encrypted, and opens SSH forwards. A plain browser keeps the catalog in local storage and has no
// SSH, so `ssh` is absent there.
export interface ClientPlatform {
  readonly catalog: {
    readonly list: () => Promise<ReadonlyArray<SavedEnvironment>>;
    readonly save: (environment: SavedEnvironment) => Promise<void>;
    readonly remove: (environmentId: string) => Promise<void>;
    // False when a token couldn't be kept safely (the desktop app with no keychain). Absent means yes.
    readonly canSaveTokens?: () => Promise<boolean>;
    // Why the catalog can't be read and written now, in a sentence, or null when it can, as with
    // the desktop app's file left unreadable. Absent means it always can.
    readonly problem?: () => Promise<string | null>;
    // Moves the catalog that can't be read aside, never deleting it, so the list starts empty.
    // Gives where it went. Only where `problem` can say one is wrong.
    readonly setAside?: () => Promise<string>;
    // Where the catalog is shared with other copies of the app (the hosted app's other tabs): calls
    // `listener` with each environment another copy forgot, which this one should stop using too.
    readonly onForgotten?: (listener: (environmentId: string) => void) => void;
  };
  // Runnerbox Connect, through the desktop app's main process, which holds the Clerk sign-in, or
  // the hosted app's page, which signs in with Clerk itself.
  readonly connect?: {
    readonly status: () => Promise<{ readonly relayUrl: string | null; readonly signedIn: boolean }>;
    // Signs in at a relay the user names. Absent in the hosted app, whose relay is fixed at deploy.
    readonly signIn?: (relayUrl: string) => Promise<void>;
    // The relay this build signs in to with one press, which its builder chose. The person can still
    // name another. Absent where the build names none.
    readonly defaultRelayUrl?: string;
    readonly signOut: () => Promise<void>;
    readonly environments: () => ReturnType<RelayClient["linked"]>;
    // The person and the organizations they belong to, with each one's name and their role there.
    readonly owners: () => Promise<OwnersResponse>;
    // How many links `owner`, or the person's own account when it's absent, holds against its cap;
    // null from a relay older than this.
    readonly linkUsage?: (owner?: OrgOwner) => Promise<LinkUsage | null>;
    // Where the relay sells plans that raise a cap, or null where it names none, and opening that
    // page in the system browser. The desktop app's; the hosted page shows Clerk's Billing instead.
    readonly plansUrl?: () => Promise<string | null>;
    readonly openPlans?: () => Promise<void>;
    // True where the platform keeps no pins between loads (the hosted app): a linked environment
    // must then come with the key the relay pinned, or it isn't added. The desktop keeps the key
    // its first session proves, so it can take one from an older relay that sends none.
    readonly requiresRelayPin?: boolean;
    // True where saved environments last one sign-in (the hosted app), so a Connect route the relay
    // stops listing is forgotten. The desktop's outlive a sign-in, and one account's list says
    // nothing of routes another account added, so there such a route stays until it's forgotten.
    readonly followsRelayList?: boolean;
    // Where the account's alerts go beyond the app, and connecting or leaving Slack, whose install
    // screen opens in the browser.
    readonly alertDestinations?: () => Promise<AlertDestinations>;
    readonly connectSlack?: () => Promise<void>;
    readonly disconnectSlack?: () => Promise<void>;
    // Asks the relay for a one-time credential bound to the key with this thumbprint, through
    // `owner`'s link, or the person's own when it's absent.
    readonly requestCredential: (environmentId: string, clientProofKeyThumbprint: string, owner?: OrgOwner) => Promise<ConnectResponse>;
    // A new proof key, kept by the platform, and DPoP proofs signed with it. The desktop app keeps
    // keys in main, where WebCrypto is always there; its renderer, served from a scheme that isn't a
    // secure context, has none.
    readonly createProofKey: () => Promise<{ readonly keyId: string; readonly thumbprint: string }>;
    readonly prove: (keyId: string, request: { readonly method: string; readonly url: string }) => Promise<string>;
  };
  // Where a paired session must be bound to a key the platform keeps (the hosted app, whose
  // storage a later script could read): pairing makes a key here, and the session's token works
  // only with proofs from it. The catalog keeps the key with the environment it was saved with.
  readonly pairingKeys?: {
    readonly create: () => Promise<{ readonly keyId: string; readonly thumbprint: string }>;
    readonly prove: (keyId: string, request: { readonly method: string; readonly url: string }) => Promise<string>;
  };
  readonly ssh?: {
    // Forwards a local port to the route's server and returns the URL to use, reusing a live forward.
    // `host` is set when the machine at a numbered name (`example-2.local`) proved the key known for
    // its root's name (`example.local`): the name a pairing saves the route under.
    readonly openTunnel: (route: SshRoute) => Promise<{ readonly baseUrl: string; readonly host?: string }>;
    readonly closeTunnel: (route: SshRoute) => Promise<void>;
    // Runs `<serverCommand> pair --json` over SSH, so pairing needs no code typed by hand.
    // `fetchId`, the caller's own number for this fetch, is what `cancelPairingCode` names to stop
    // it and any search for the machine under another name. A number, not a signal: the desktop
    // app's bridge carries plain data and functions only, and drops a signal's methods.
    readonly fetchPairingCode: (route: SshRoute, fetchId?: number) => Promise<{ readonly code: string; readonly environmentId: string }>;
    readonly cancelPairingCode?: (fetchId: number) => Promise<void>;
    // The host names in the user's `~/.ssh/config`, for the first-run page to offer. Names only,
    // read on asking; no host is contacted.
    readonly configHosts?: () => Promise<ReadonlyArray<string>>;
    // Runnerbox machines announcing themselves on the local network, as SSH host names
    // (`<name>.local`), each time the list changes, until the returned function is called. Names
    // only; none is contacted.
    readonly browseNetwork?: (listener: (hosts: ReadonlyArray<string>) => void) => () => void;
  };
  // macOS's Local Network privacy, which can keep the app's ssh off the network. The desktop app's
  // on macOS alone. macOS has no way to ask whether it's allowed, so the app only tries again.
  readonly localNetwork?: {
    // Opens System Settings at Privacy & Security, Local Network, and nothing else. Rejects when it can't.
    readonly openSettings: () => Promise<void>;
    // Whether there's a machine to wait for: the one this page's ssh last couldn't reach, unless
    // ssh's config sends it through a jump host or proxy.
    readonly canWait: () => Promise<boolean>;
    // Tries that machine with a plain TCP connect every second or two, and calls `onEnd` once: true
    // when it answered, false when it gave up after some minutes. The returned function stops it.
    readonly waitForMachine: (onEnd: (reached: boolean) => void) => () => void;
    // Quits and opens the app again, which then hands `host`, the name typed, to the first page once.
    readonly relaunch: (host: string) => Promise<void>;
    // The host the last relaunch handed over, once; null after that, or when there was none.
    readonly takeHandOff: () => Promise<string | null>;
  };
  // The desktop app updating itself. Absent in a browser, which the server's own release updates.
  readonly updates?: {
    readonly state: () => Promise<UpdateState>;
    // Calls `listener` on every change until the returned function is called.
    readonly subscribe: (listener: (state: UpdateState) => void) => () => void;
    readonly setChannel: (channel: UpdateChannel) => Promise<void>;
    readonly check: () => Promise<void>;
    // Quits and installs the downloaded update, then opens the app again.
    readonly install: () => Promise<void>;
  };
  // Puts text on the system clipboard, where the page can't itself: the desktop app's page isn't a
  // secure context, so it has no `navigator.clipboard`. Write only; nothing reads the clipboard back.
  readonly writeClipboard?: (text: string) => Promise<void>;
}
