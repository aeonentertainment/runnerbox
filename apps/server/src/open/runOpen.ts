import { ALL_SCOPES, DESCRIPTOR_PATH, pairingLink } from "@runnerbox/contracts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as AuthStore from "../auth/AuthStore.ts";
import * as CloudLink from "../cloud/CloudLink.ts";
import * as EnvironmentIdentity from "../environment/EnvironmentIdentity.ts";
import { layerServer } from "../server.ts";
import { explainGitHubError } from "runnerbox/src/github/explain-github-error.ts";
import { createGitHubClient, findToken } from "runnerbox/src/github/github-client.ts";
import { firstRead } from "./firstRead.ts";
import { openBrowser } from "./openBrowser.ts";

export type OpenOptions = { readonly repo: string | null; readonly port: number; readonly stateDir: string; readonly label?: string };

// Where `open` lands once paired: Speed and cost for the repository, which from job history alone
// says where the time goes, the typical job and wait, and GitHub's minutes, and fills in as the
// first read goes; Runs is only the list. With no repository, Home.
const landing = (repo: string | null) => (repo === null ? undefined : `/speed?repo=${encodeURIComponent(repo)}`);

// What answers at `origin`: this machine's server (the one for this state directory), another
// runnerbox's, something else, or nothing.
async function whoAnswers(origin: string, environmentId: string) {
  const response = await fetch(`${origin}${DESCRIPTOR_PATH}`, { signal: AbortSignal.timeout(1500) }).catch(() => null);
  if (response === null) return "nothing" as const;
  const body: unknown = await response.json().catch(() => null);
  if (typeof body !== "object" || body === null || !("environmentId" in body)) return "other" as const;
  return body.environmentId === environmentId ? ("ours" as const) : ("another" as const);
}

const CODE_MS = 2 * 60_000;

// Throws the sentence a person can act on when this machine's GitHub login, or none, can't read the
// repository's Actions: one request.
async function canRead(repo: string) {
  const token = findToken();
  await createGitHubClient(token)
    .workflowCount(repo)
    .catch((error: unknown) => {
      throw new Error(explainGitHubError(error, repo, token !== null));
    });
}

const servesApp = (origin: string) =>
  fetch(`${origin}/config.json`, { signal: AbortSignal.timeout(1500) })
    .then((response) => response.json())
    .then((body: unknown) => typeof body === "object" && body !== null && "self" in body)
    .catch(() => false);

// `runnerbox open`: the app in this machine's browser, paired, reading `repo`'s history. It uses the
// server already running for this state directory, or starts one on loopback, without announcing
// it, for as long as it runs.
export const runOpen = ({ repo, port, stateDir, label }: OpenOptions) =>
  Effect.gen(function* () {
    const origin = `http://127.0.0.1:${port}`;
    // Before anything opens: a repository this machine's GitHub login can't read would open the app
    // on nothing, so it says what to fix instead.
    if (repo !== null) yield* Effect.tryPromise({ try: () => canRead(repo), catch: (error) => (error instanceof Error ? error : new Error(String(error))) });
    if (repo === null) console.log("This isn't a clone of a GitHub repository, so no history is read. Name one: runnerbox open owner/name");
    const { descriptor } = yield* EnvironmentIdentity.EnvironmentIdentity;
    const auth = yield* AuthStore.AuthStore;
    const answering = yield* Effect.promise(() => whoAnswers(origin, descriptor.environmentId));
    if (answering === "another") return yield* Effect.fail(new Error(`Another runnerbox server, for another state directory, answers at ${origin}. Pass --port for this one.`));
    if (answering === "other") return yield* Effect.fail(new Error(`Something that isn't runnerbox answers at ${origin}. Pass --port.`));
    const started = answering === "nothing";
    if (started) {
      const server = yield* Effect.forkScoped(Layer.launch(layerServer({ host: "127.0.0.1", port, stateDir, noAnnounce: true, ...(label ? { label } : {}) }, Effect.void)));
      // Up once it answers as this machine's; a server that stops first says why.
      const up = Effect.promise(() => whoAnswers(origin, descriptor.environmentId)).pipe(Effect.repeat({ schedule: Schedule.spaced("200 millis"), until: (now) => now === "ours" }));
      const failed = Fiber.join(server).pipe(
        Effect.catchCause((cause) => {
          const why = Cause.squash(cause);
          return Effect.succeed(why instanceof Error ? why.message : String(why));
        }),
        Effect.flatMap((why) => Effect.fail(new Error(`runnerbox serve didn't start at ${origin}: ${typeof why === "string" ? why : "it stopped."}`))),
      );
      yield* Effect.raceFirst(up, failed).pipe(Effect.timeoutOrElse({ duration: "60 seconds", orElse: () => Effect.fail(new Error(`runnerbox serve didn't start at ${origin} within a minute.`)) }));
      const linked = yield* (yield* CloudLink.CloudLink).state.pipe(Effect.orElseSucceed(() => null));
      if (linked !== null) console.log(`This machine is linked to Runnerbox Connect, so the server reaches its relay too, as serve does.`);
    } else if (!(yield* Effect.promise(() => servesApp(origin)))) {
      return yield* Effect.fail(new Error(`The runnerbox server at ${origin} is older, without the app. Update it, or stop it and run runnerbox open again.`));
    }
    console.log(started ? `Started runnerbox at ${origin}, for as long as this runs.` : `Using the runnerbox server at ${origin}.`);

    // The same scopes a person at the machine gets from `serve` or `pair`, for one use, within
    // CODE_MS: the browser opens it within seconds, and a page already paired throws it away.
    const { code, expiresAt } = yield* auth.createPairingCode(ALL_SCOPES, { ttlMs: CODE_MS });
    const to = landing(repo);
    const link = pairingLink(origin, { address: origin, code, ...(to === undefined ? {} : { to }) });
    const opened = yield* Effect.promise(() => openBrowser(link));
    if (opened) console.log("Opened it in your browser.");
    else {
      console.log(`Open this link in a browser on this machine. It works once, within 2 minutes:\n${link}`);
      if (process.env.SSH_CONNECTION) console.log(`Over SSH, first run this on your own computer, then open the link there: ssh -N -L ${port}:127.0.0.1:${port} <this machine>`);
    }
    // "Paired" once the page has used the code, or thrown it away as one already paired does.
    yield* Effect.forkScoped(
      auth.pairingCodeWaiting(code).pipe(
        Effect.orElseSucceed(() => false),
        Effect.repeat({ schedule: Schedule.spaced("500 millis"), while: (waiting) => waiting }),
        Effect.andThen(Clock.currentTimeMillis),
        Effect.flatMap((now) => Effect.sync(() => console.log(now < Date.parse(expiresAt) ? "Paired in your browser." : "The link ran out before a browser used it. Run runnerbox open again."))),
      ),
    );

    if (repo !== null) {
      const controller = new AbortController();
      const reading = firstRead(repo, stateDir, controller.signal);
      // Ctrl-C stops the read, which lets go of its lock once its last requests have settled.
      const line = yield* Effect.tryPromise({ try: () => reading, catch: (error) => (error instanceof Error ? error : new Error(String(error))) }).pipe(
        Effect.onInterrupt(() => Effect.promise(() => (controller.abort(), reading.catch(() => undefined)))),
      );
      console.log(line);
    }
    if (!started) return;
    console.log(`Serving the app at ${origin}. Ctrl-C stops it.`);
    return yield* Effect.never;
  });
