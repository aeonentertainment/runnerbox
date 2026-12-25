import { spawn } from "node:child_process";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { clerkEndpoints, deviceAuthorize, loopbackAuthorize } from "@runnerbox/connect/oauth";
import { RelayError, relayClient } from "@runnerbox/connect/relay";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ALL_SCOPES, AuthScope, GitHubLogin, type OrgOwner, type OwnersResponse, type RelayConfig } from "@runnerbox/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { stateDir } from "runnerbox/src/tracking/state-dir.ts";
import * as AuthStore from "./auth/AuthStore.ts";
import { pairingLinkFor } from "./auth/pairingLink.ts";
import * as CloudLink from "./cloud/CloudLink.ts";
import { organizationNamed } from "./cloud/organizationNamed.ts";
import { refusalSaid } from "./cloud/refusalSaid.ts";
import * as ServerPaths from "./config/ServerPaths.ts";
import { runOpen } from "./open/runOpen.ts";
import { githubRepoOf, localRepo } from "runnerbox/src/github/local-repo.ts";
import { REPO_NAME } from "runnerbox/src/github/github-client.ts";
import * as EnvironmentIdentity from "./environment/EnvironmentIdentity.ts";
import { SERVER_COMMANDS } from "./commandNames.ts";
import { layerServer } from "./server.ts";
import { findCodex } from "./threads/provider/CodexAdapter.ts";
import { codexEnv, codexHome } from "./threads/provider/codexCommand.ts";

const USAGE = `Usage:
  runnerbox serve [--host <address>] [--port <n>] [--label <name>] [--no-announce]
  runnerbox open [owner/name] [--port <n>]
  runnerbox pair [--scopes <list>] [--address <url> --app <url>] [--json]
  runnerbox mcp-token [--label <name>]
  runnerbox link --relay <url> [--org <id or name>] [--members-only] [--github-account <login>]...
                 [--device] [--tunnel-port <n>] [--relay-checks-github]
  runnerbox unlink
  runnerbox link-status
  runnerbox codex-login [--device] [--sign-out]

serve: answers the desktop app over HTTP and WebSocket, and serves the web app itself at
  http://127.0.0.1:4517 to a browser on this machine. Binds 127.0.0.1:4517 by default; reach
  it from another machine over SSH, or through an HTTPS proxy such as tailscale serve, rather
  than binding a public address.
  While it runs, it announces this machine on the local network (mDNS, as _runnerbox._tcp) so the
  desktop app on another computer there lists it: the name this machine's mDNS responder answers
  for (Avahi on Linux, Bonjour on macOS), that it's runnerbox, and SSH's port 22. Any network with
  a private address counts, a cafe's or an office's as much as home. It sends only on ports a
  device backs with private addresses alone, never a VM or container bridge, VPN or tailnet, and on
  Linux only while Avahi runs. Connecting still goes over SSH. --no-announce turns it off for this
  run; an app paired with access:write turns it off for good.
open: opens the app in this machine's browser, paired, on the repository's speed and cost, and
  reads its last 7 days of job history from GitHub while you watch, with your gh login or
  GITHUB_TOKEN. Inside a clone it reads that clone's repository. It uses the serve already
  running for this machine on --port (default 4517), or starts one on 127.0.0.1 that doesn't
  announce itself, and Ctrl-C stops it. The browser pairs through a one-time link, with the
  scopes pair gives, which works once: within 2 minutes when a browser opens it, or 15 when
  it's printed. With $BROWSER set it opens that; with no browser it prints the link. Nothing is
  sent anywhere but GitHub, unless this machine is linked to Runnerbox Connect, whose relay the
  server it starts reaches as serve does.
pair: prints a one-time code, valid for 15 minutes, that pairs one client. --scopes is a
  comma-separated subset of ${ALL_SCOPES.join(",")} (default: all). With --address, where a
  browser reaches this server, and --app, where the hosted web app is served, it also prints a
  link that opens the app's pairing form filled in. The link holds the code, and the app's page
  reads it, so the app can pair with this server itself, with the code's scopes. Use only an app
  you trust, and for one you don't run, pass --scopes with fewer.
link: signs in to a Runnerbox Connect relay and links this environment, so your apps can reach
  it through a managed tunnel. Opens a browser, or with --device shows a code to approve from
  any browser, for a machine you reach over SSH. --tunnel-port is the loopback port serve opens
  for the tunnel alone (default: --port plus one); it serves Connect and nothing else.
  --org links it to an organization you're an admin of, so its members reach it; without it,
  a terminal asks when you're an admin of any, and otherwise it's linked to you alone.
  Members get reading; admins also change review settings and memory. --members-only gives
  every Connect session reading only, whatever the relay says their role is. Each
  --github-account (an organization or user login) is one whose repositories a Connect admin may
  change review settings and memory for; none by default. An app paired with access:write can
  change both later. A machine already linked must be unlinked first.
  --relay-checks-github lets the relay check this machine's GitHub access, which sends it the
  GitHub token serve signs in with, so it can deliver GitHub events and bot passes. Whoever runs
  the relay could read that token. Off by default; an app paired with access:write can change it.
unlink: removes the link and its tunnel. link-status: shows the link.
codex-login: signs in runnerbox's own Codex home, under the state directory, for Codex accounts
  that use a login. It never touches ~/.codex. Opens a browser, or with --device shows a code to
  approve from any browser. --sign-out signs that home out and deletes it.
mcp-token: prints a token for an MCP client to send as a Bearer token to /mcp. It reads history
  and runner state, and works nowhere else. Revoke it from the app's access list.

Reads what \`report\` and \`up\` recorded under XDG_STATE_HOME/runnerbox, as they do.`;

const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);
const isGitHubLogin = Schema.is(GitHubLogin);
const decodeScopes = Schema.decodeUnknownSync(Schema.Array(AuthScope));

// Runs one server command, given the arguments after `runnerbox`.
export function runServerCommand(args: string[]) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      host: { type: "string", default: "127.0.0.1" },
      port: { type: "string", default: "4517" },
      label: { type: "string" },
      scopes: { type: "string" },
      address: { type: "string" },
      app: { type: "string" },
      json: { type: "boolean", default: false },
      relay: { type: "string" },
      device: { type: "boolean", default: false },
      "tunnel-port": { type: "string" },
      "relay-checks-github": { type: "boolean", default: false },
      org: { type: "string" },
      "members-only": { type: "boolean", default: false },
      "github-account": { type: "string", multiple: true },
      "sign-out": { type: "boolean", default: false },
      "no-announce": { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
  });
  const [command, ...rest] = positionals;
  if (command === "open" && !values.help && rest.length <= 1) return open(rest[0], values.port, values.label);
  if (values.help || rest.length > 0 || !SERVER_COMMANDS.includes(command ?? "")) {
    console.log(USAGE);
    process.exitCode = values.help ? 0 : 2;
    return;
  }
  const dir = stateDir();
  const paths = ServerPaths.layer(dir);

  if (command === "link" || command === "unlink" || command === "link-status") {
    const layer = CloudLink.layer.pipe(
      Layer.provideMerge(Layer.mergeAll(AuthStore.layer, EnvironmentIdentity.layer(values.label))),
      Layer.provideMerge(paths),
      Layer.provideMerge(NodeServices.layer),
    );
    const program = Effect.gen(function* () {
      const link = yield* CloudLink.CloudLink;
      if (command === "link-status") {
        const state = yield* link.state;
        if (!state) {
          const removed = yield* link.ended;
          if (removed === null) return console.log("Not linked.");
          console.log(`The relay removed this machine's link at ${removed.unlinkedAt} (learned at ${removed.learnedAt}). It was to ${removed.link.relayUrl} as ${removed.link.httpBaseUrl}, for ${CloudLink.ownerOf(removed.link).id}.`);
          return console.log("No Connect session is served and the tunnel connector stops. The link's files are kept in the state directory; `runnerbox unlink` clears them, or `runnerbox link` links again.");
        }
        const owner = CloudLink.ownerOf(state);
        const policy = yield* link.policy;
        console.log(`Linked to ${state.relayUrl} as ${state.httpBaseUrl}, since ${state.linkedAt}.`);
        console.log(owner.kind === "org" ? `Owner: the organization ${owner.id}${state.linkedBy === undefined ? "" : `, linked by ${state.linkedBy}`}.` : `Owner: ${owner.id}, alone.`);
        console.log(policy.membersOnly ? "Members only: every Connect session reads, whatever its role." : owner.kind === "org" ? "Admins of the organization also change review settings and memory." : "Your Connect sessions also change review settings and memory.");
        console.log(policy.githubAccounts.length === 0 ? "A Connect admin can't change review settings for any repository." : `A Connect admin can change review settings for repositories of: ${policy.githubAccounts.join(", ")}.`);
        return console.log(state.relayChecksGitHubAccess === true ? "The relay may check this machine's GitHub access, with its GitHub token." : "The relay never gets this machine's GitHub token.");
      }
      if (command === "unlink") {
        yield* link.unlink;
        return console.log("Unlinked. The relay removed this environment's tunnel.");
      }
      const relayUrl = values.relay;
      if (!relayUrl || !/^https:\/\//.test(relayUrl)) return yield* Effect.fail(new Error("link needs --relay https://..."));
      const tunnelPort = Number(values["tunnel-port"] ?? Number(values.port) + 1);
      if (!Number.isInteger(tunnelPort) || tunnelPort < 1 || tunnelPort > 65535) return yield* Effect.fail(new Error("--tunnel-port must be a port number"));
      const githubAccounts = values["github-account"] ?? [];
      if (!githubAccounts.every(isGitHubLogin)) return yield* Effect.fail(new Error("--github-account takes a GitHub login, such as example"));
      if ((yield* link.state) !== null) return yield* new CloudLink.AlreadyLinked();
      const config = yield* Effect.tryPromise(() => relayClient(relayUrl).config());
      const linking = Effect.gen(function* () {
        const accessToken = yield* Effect.tryPromise(() => signIn(config, values.device));
        const { owner, userId } = yield* Effect.tryPromise(() => chooseOwner(relayUrl, accessToken, values.org));
        const state = yield* link.link({ relayUrl, accessToken, ...(userId === undefined ? {} : { userId }), tunnelPort, relayChecksGitHubAccess: values["relay-checks-github"], ...(owner === undefined ? {} : { owner }), policy: { membersOnly: values["members-only"], githubAccounts } });
        console.log(`Linked. ${owner === undefined ? "Apps signed in to the same account" : "Members of the organization, signed in to its relay,"} can reach this environment at ${state.httpBaseUrl}.`);
        console.log("Restart serve to start the tunnel connector.");
      });
      return yield* linking.pipe(sayRefusals(config.plansUrl));
    });
    return NodeRuntime.runMain(program.pipe(sayRefusals(undefined), Effect.provide(layer)));
  }

  if (command === "codex-login") return codexLogin(join(dir, ".server"), values.device, values["sign-out"]);

  if (command === "mcp-token") {
    const label = values.label ?? "agent";
    const program = Effect.gen(function* () {
      const store = yield* AuthStore.AuthStore;
      const { token } = yield* store.mintMcpToken(label);
      console.log(`MCP token for "${label}", shown once:\n${token}\n`);
      console.log(`For Claude Code, with the server on its default address:`);
      console.log(`  claude mcp add --transport http runnerbox http://127.0.0.1:4517/mcp --header "Authorization: Bearer ${token}"`);
    });
    return NodeRuntime.runMain(program.pipe(Effect.provide(AuthStore.layer.pipe(Layer.provideMerge(paths), Layer.provideMerge(NodeServices.layer)))));
  }

  if (command === "pair") {
    const scopes = values.scopes === undefined ? ALL_SCOPES : decodeScopes(values.scopes.split(","));
    // Checked first, so a mistyped flag spends no code.
    const pairing = pairingLinkFor({ address: values.address, app: values.app });
    const program = Effect.gen(function* () {
      const store = yield* AuthStore.AuthStore;
      const { descriptor } = yield* EnvironmentIdentity.EnvironmentIdentity;
      const code = yield* store.createPairingCode(scopes);
      // The SSH route reads this line, so it stays one JSON object.
      if (values.json) return console.log(JSON.stringify({ ...code, environmentId: descriptor.environmentId, ...(pairing === undefined ? {} : { link: pairing.link(code.code) }) }));
      console.log(`Pairing code: ${code.code}\nScopes: ${code.scopes.join(", ")}\nExpires: ${code.expiresAt}`);
      // It carries the code, so it goes only where the code does.
      if (pairing !== undefined) {
        console.log(`Pairing link, which works once and for 15 minutes:\n${pairing.link(code.code)}`);
        console.log(`Open it only if you trust ${pairing.app}: its page receives the code. For an app you don't run, use --scopes.`);
      }
    });
    const layer = Layer.mergeAll(AuthStore.layer, EnvironmentIdentity.layer(values.label)).pipe(
      Layer.provideMerge(paths),
      Layer.provideMerge(NodeServices.layer),
    );
    return NodeRuntime.runMain(program.pipe(Effect.provide(layer)));
  }

  const port = Number(values.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`Invalid --port ${values.port}`);
  if (!LOOPBACK.has(values.host)) {
    console.error(`Warning: listening on ${values.host}, not loopback. Anyone who can reach it can try to pair.`);
  }
  const announce = Effect.gen(function* () {
    const store = yield* AuthStore.AuthStore;
    const { descriptor } = yield* EnvironmentIdentity.EnvironmentIdentity;
    console.log(`runnerbox server for ${descriptor.label} (${descriptor.environmentId})`);
    console.log(`Listening on http://${values.host}:${port}, reading ${dir}`);
    // Only to a terminal: under a service the line lands in a log that other accounts may read.
    if (!process.stdout.isTTY) return console.log("Run `runnerbox pair` for a pairing code.");
    const code = yield* store.createPairingCode(ALL_SCOPES);
    console.log(`Pairing code: ${code.code} (expires ${code.expiresAt})`);
  });
  // A stop to the process group reaches a supervised server twice, directly and from the supervisor.
  // runMain lets go of the signal once the server has stopped, before the process is gone, and the
  // second landing then killed it by signal, so a clean stop exited 143. These keep it handled.
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => undefined);
  NodeRuntime.runMain(Layer.launch(layerServer({ host: values.host, port, stateDir: dir, noAnnounce: values["no-announce"], ...(values.label ? { label: values.label } : {}) }, announce)));
}

// `open`, for the repository named, or else the clone this runs in, or none.
function open(named: string | undefined, portText: string, label: string | undefined) {
  // A pasted GitHub URL names its repository too.
  const repo = named === undefined ? localRepo(process.cwd()) : (githubRepoOf(named) ?? named);
  if (repo !== null && !REPO_NAME.test(repo)) {
    console.error("That isn't a repository name like owner/name.");
    process.exitCode = 2;
    return;
  }
  const port = Number(portText);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`Invalid --port ${portText}`);
  const dir = stateDir();
  const layer = CloudLink.layer.pipe(Layer.provideMerge(Layer.mergeAll(AuthStore.layer, EnvironmentIdentity.layer(label))), Layer.provideMerge(ServerPaths.layer(dir)), Layer.provideMerge(NodeServices.layer));
  const program = Effect.scoped(runOpen({ repo, port, stateDir: dir, ...(label ? { label } : {}) })).pipe(
    Effect.catch((error) =>
      Effect.sync(() => {
        console.error(error.message);
        process.exitCode = 1;
      }),
    ),
  );
  NodeRuntime.runMain(program.pipe(Effect.provide(layer)));
}

// Runs `codex login` or `codex logout` against runnerbox's own Codex home, with the same
// allow-listed environment turns get, so a CODEX_HOME or key in this shell can't redirect it.
async function codexLogin(serverDir: string, device: boolean, signOut: boolean) {
  const executable = findCodex();
  const home = codexHome(serverDir);
  const run = (args: ReadonlyArray<string>) =>
    new Promise<number>((resolve) => {
      if (executable === null) return resolve(1);
      const child = spawn(executable, args, { stdio: "inherit", env: codexEnv(process.env, home) });
      child.once("error", () => resolve(1));
      child.once("close", (exit) => resolve(exit ?? 1));
    });
  // Signing out removes the home even when `codex` is gone or its logout fails, and says which.
  if (signOut) {
    const code = executable === null ? null : await run(["logout"]);
    await rm(home, { recursive: true, force: true });
    if (code === 0) return console.log(`Signed out, and removed ${home}.`);
    console.error(`Removed ${home}, but ${code === null ? "Codex isn't installed to sign it out" : "`codex logout` failed"}, so its login may still be valid until it expires or is revoked from the ChatGPT account.`);
    process.exitCode = 1;
    return;
  }
  if (executable === null) {
    console.error("Install Codex on this machine first.");
    process.exitCode = 1;
    return;
  }
  await mkdir(home, { recursive: true, mode: 0o700 });
  const code = await run(["login", ...(device ? ["--device-auth"] : [])]);
  if (code === 0) console.log(`Signed in. Runnerbox's Codex home is ${home}.`);
  process.exitCode = code;
}

// The organization to link for, or none for the person, and who signed in as the relay's verified
// answer says. `org` names one by ID or name, which must be one the person is an admin of. Without
// it, a terminal asks when they're an admin of any; a relay older than owners has none to offer,
// and doesn't say who signed in.
async function chooseOwner(relayUrl: string, accessToken: string, org: string | undefined): Promise<{ readonly owner?: OrgOwner; readonly userId?: string }> {
  const listed = await relayClient(relayUrl)
    .owners(accessToken)
    .catch((error: unknown) => {
      if (error instanceof RelayError && error.status === 404) return null;
      throw error;
    });
  const owner = await pickOwner(listed, org);
  return { ...(owner === undefined ? {} : { owner }), ...(listed === null ? {} : { userId: listed.userId }) };
}

async function pickOwner(listed: OwnersResponse | null, org: string | undefined): Promise<OrgOwner | undefined> {
  const administered = (listed?.owners ?? []).flatMap((choice) => (choice.owner.kind === "org" && choice.role === "admin" ? [{ owner: choice.owner, name: choice.name }] : []));
  if (org !== undefined) {
    if (listed === null) throw new Error("This relay doesn't link machines to organizations yet.");
    return organizationNamed(administered, org);
  }
  if (administered.length === 0 || !process.stdin.isTTY || !process.stdout.isTTY) return undefined;
  console.log("Link this machine to:\n  0. You alone");
  administered.forEach((choice, index) => console.log(`  ${index + 1}. ${choice.name} (${choice.owner.id}), for its members`));
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    for (;;) {
      const typed = (await prompt.question("Number: ")).trim();
      const answer = typed === "" ? Number.NaN : Number(typed);
      if (answer === 0) return undefined;
      const picked = administered[answer - 1];
      if (Number.isInteger(answer) && picked !== undefined) return picked.owner;
    }
  } finally {
    prompt.close();
  }
}

// A refusal from the relay, or a link already there or missing, is an answer, not a crash: it's
// said in a line, with no stack, and the command exits 1. Any other failure keeps its stack.
const sayRefusals =
  (plansUrl: string | undefined) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.catch((error) => {
        const said = refusalSaid(error, plansUrl);
        if (said === null) return Effect.fail(error);
        return Effect.sync(() => {
          console.error(said);
          process.exitCode = 1;
        });
      }),
    );

// Signs in to the relay's Clerk app as the CLI's public OAuth client, and returns an access token.
async function signIn(config: RelayConfig, device: boolean) {
  const endpoints = clerkEndpoints(config.clerkFrontendApi);
  const tokens = device
    ? await deviceAuthorize({
        endpoints,
        clientId: config.cliClientId,
        onCode: ({ userCode, verificationUri }) => console.log(`Open ${verificationUri} in any browser and enter ${userCode}.`),
      })
    : await loopbackAuthorize({
        endpoints,
        clientId: config.cliClientId,
        openBrowser: (url) => {
          console.log(`Opening a browser to sign in. If it doesn't open, visit:\n${url}`);
          const opener = process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer" : "xdg-open";
          spawn(opener, [url], { stdio: "ignore", detached: true }).on("error", () => {}).unref();
        },
      });
  return tokens.accessToken;
}
