import { join } from "node:path";
import { type Announcement as AnnouncementView, AnnouncementError, type AnnouncementRenamed, type AnnouncementState } from "@runnerbox/contracts";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { writeFileAtomic } from "../config/atomicWrite.ts";
import * as ServerPaths from "../config/ServerPaths.ts";
import { mdnsPublisher, type Published, type Publisher } from "./announcer.ts";
import { readHostFacts } from "./hostFacts.ts";
import { announcePlan, type HostFacts, planKey } from "./plan.ts";
import { responderRenamed } from "./renamed.ts";

// Announces this machine on the local network while `serve` runs, so the desktop app on another
// computer there lists it, unless the owner turned it off (`.server/announce.json`) or `serve`
// was started with `--no-announce`. It must never matter to the rest of the server: nothing here
// fails a caller but writing the switch, a failure to announce is logged once per cause and tried
// again on the next half-minute pass, and stopping sends goodbyes for at most a second.
const AnnounceFile = Schema.Struct({ v: Schema.Literal(1), enabled: Schema.Boolean });
const decodeFile = Schema.decodeUnknownEffect(Schema.fromJsonString(AnnounceFile));

const REPLAN_EVERY = "30 seconds";
const READY_WITHIN = "10 seconds";
const STOP_WITHIN = "1 second";

export class Announcement extends Context.Service<
  Announcement,
  {
    readonly status: Effect.Effect<AnnouncementView, AnnouncementError>;
    readonly setEnabled: (enabled: boolean) => Effect.Effect<AnnouncementView, AnnouncementError>;
  }
>()("runnerbox/server/announce/Announcement") {}

// A machine that couldn't be read: nothing to announce, or to say about its name.
const NO_HOST: HostFacts = { inContainer: false, hostName: null, responderName: null, responder: null, interfaces: [] };

// What a server announces with. `serve` uses the machine and its own sockets; tests and the fixture server
// pass stand-ins, so nothing they run reaches a real network.
export type AnnounceWiring = { readonly optionOff: boolean; readonly host: () => Promise<HostFacts>; readonly publisher: Publisher };
export const serveWiring = (optionOff: boolean): AnnounceWiring => ({ optionOff, host: readHostFacts, publisher: mdnsPublisher });
// Announces nothing and says so as `--no-announce` would.
export const quietWiring: AnnounceWiring = {
  optionOff: true,
  host: async () => NO_HOST,
  publisher: () => {
    throw new Error("never published");
  },
};

const make = (wiring: AnnounceWiring) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const { serverDir } = yield* ServerPaths.ServerPaths;
    const path = join(serverDir, "announce.json");
    const unreadable = () => new AnnouncementError({ reason: "unreadable" });
    const lock = yield* Semaphore.make(1);

    const readEnabled = fs.readFileString(path).pipe(
      Effect.map(Option.some),
      Effect.catchTag("PlatformError", (error) => (error.reason._tag === "NotFound" ? Effect.succeed(Option.none<string>()) : Effect.fail(error))),
      // On unless the owner turned it off.
      Effect.flatMap((text) => (Option.isSome(text) ? decodeFile(text.value).pipe(Effect.map((file) => file.enabled)) : Effect.succeed(true))),
      Effect.mapError(unreadable),
    );
    const writeEnabled = (enabled: boolean) =>
      fs.makeDirectory(serverDir, { recursive: true, mode: 0o700 }).pipe(Effect.andThen(writeFileAtomic(fs, path, `${JSON.stringify({ v: 1, enabled })}\n`)), Effect.mapError(unreadable));

    let current: { readonly key: string; readonly published: Published } | null = null;
    let state: AnnouncementState = "off";
    // Ports chosen that couldn't be used while it announces on the rest.
    let notOn: ReadonlyArray<string> = [];
    // The name the responder answers for, when it added a number to the host name. Read on every
    // pass whether or not it announces, since the machine is reached by that name either way.
    let renamed: AnnouncementRenamed | null = null;
    const logged = new Set<string>();
    const logOnce = (cause: string, where = "the local network") => {
      const line = `Not announcing on ${where}: ${cause}`;
      return logged.has(line) ? Effect.void : Effect.sync(() => logged.add(line)).pipe(Effect.andThen(Effect.logWarning(line)));
    };

    const withdraw = Effect.gen(function* () {
      if (current === null) return;
      const { published } = current;
      current = null;
      yield* Effect.tryPromise(() => published.stop()).pipe(Effect.timeout(STOP_WITHIN), Effect.ignore);
    });

    // Brings what's announced in line with the plan. An unreadable switch counts as off, so a
    // broken file never announces what the owner turned off.
    const replan = lock.withPermits(1)(
      Effect.gen(function* () {
        const enabled = yield* readEnabled.pipe(Effect.option);
        if (Option.isNone(enabled)) {
          yield* withdraw;
          state = "unreadable";
          renamed = null;
          return yield* logOnce("the setting couldn't be read, so it counts as off.");
        }
        const host = yield* Effect.tryPromise(() => wiring.host()).pipe(Effect.orElseSucceed((): HostFacts => NO_HOST));
        renamed = responderRenamed(host);
        const plan = announcePlan({ enabled: enabled.value, optionOff: wiring.optionOff, host });
        const key = planKey(plan);
        // A socket that failed since is withdrawn and tried again on this pass.
        const problem = current?.published.problem() ?? null;
        if (current !== null && current.key === key && problem === null) return;
        if (problem !== null) yield* logOnce(`${problem}.`);
        yield* withdraw;
        if (plan.kind === "quiet" || key === null) {
          state = plan.kind === "quiet" ? plan.state : "failed";
          notOn = [];
          if (state === "no_name") yield* logOnce("this machine's mDNS name isn't one SSH could reach as <name>.local.");
          return;
        }
        const published = yield* Effect.try(() => wiring.publisher(plan.record, plan.interfaces)).pipe(Effect.option);
        if (Option.isNone(published)) {
          state = "failed";
          return yield* logOnce("the responder couldn't start.");
        }
        // Held before it's ready, so a stop meanwhile still withdraws it.
        current = { key, published: published.value };
        state = "announcing";
        const ready = yield* Effect.tryPromise(() => published.value.ready).pipe(Effect.timeout(READY_WITHIN), Effect.result);
        if (ready._tag === "Failure") {
          state = "failed";
          notOn = [];
          yield* withdraw;
          return yield* logOnce(ready.failure._tag === "UnknownError" && ready.failure.cause instanceof Error ? `${ready.failure.cause.message}.` : "it didn't start in time.");
        }
        notOn = ready.success.map((port) => port.name);
        for (const port of ready.success) yield* logOnce(`${port.reason}.`, port.name);
      }),
    ).pipe(Effect.catchCause(() => Effect.void));

    // Answers once the first plan is carried out, so a status read as `serve` starts is a real one.
    const planned = yield* Deferred.make<void>();
    // An unreadable switch reads as off, with the state saying why, so the app still shows the row.
    const view = Effect.gen(function* () {
      yield* Deferred.await(planned);
      const enabled = yield* readEnabled.pipe(Effect.orElseSucceed(() => false));
      return { enabled, state, ...(notOn.length === 0 ? {} : { notOn }), ...(renamed === null ? {} : { renamed }) } satisfies AnnouncementView;
    });

    const setEnabled = Effect.fn("Announcement.setEnabled")(function* (enabled: boolean) {
      yield* Deferred.await(planned);
      yield* lock.withPermits(1)(writeEnabled(enabled));
      yield* replan;
      return yield* view;
    });

    yield* Effect.addFinalizer(() => lock.withPermits(1)(withdraw));
    yield* Effect.forkScoped(replan.pipe(Effect.andThen(Deferred.succeed(planned, undefined)), Effect.andThen(replan.pipe(Effect.repeat(Schedule.spaced(REPLAN_EVERY))))));
    return Announcement.of({ status: view, setEnabled });
  });

export const layer = (wiring: AnnounceWiring) => Layer.effect(Announcement, make(wiring));
