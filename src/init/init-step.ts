import type { RegistrarAnswer, RegistrarRequest } from "../registrar/protocol.ts";
import type { Probe } from "../setup/probe.ts";
import type { SetupStep } from "../setup/setup-check.ts";
import type { Answers } from "./answers.ts";
import type { ImageSource } from "./image-source.ts";
import type { InitPaths } from "./init-paths.ts";
import type { Prompter } from "./prompter.ts";

// What steps do to the machine beyond reading it, so tests run them against stand-ins.
export type InitSystem = {
  // Runs a command as this user and returns its exit code and output.
  run: (command: string, args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;
  // Runs a long command as this user with its output shown as it comes, and returns its exit code
  // and last lines, for saying why it failed.
  stream: (command: string, args: string[]) => Promise<{ code: number; tail: string[] }>;
  // Waits, and tells the time, so a test's clock can skip ahead.
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  // Asks for sudo now, while questions are still being asked, so the long part runs without one.
  authorizeRoot: () => Promise<void>;
  // Runs a script as root through sudo and returns its exit code.
  runAsRoot: (script: string) => Promise<number>;
  fetch: typeof fetch;
  // One request to `runnerbox serve`'s registrar socket, as `up` sends it. Throws what serve said.
  askServe: (request: RegistrarRequest) => Promise<RegistrarAnswer>;
};

export type InitContext = {
  paths: InitPaths;
  prompter: Prompter;
  // Reads the machine's memory, CPUs and disk for sizing.
  probe: Probe;
  // What `runnerbox setup check` reports now.
  checkMachine: () => Promise<SetupStep[]>;
  system: InitSystem;
  home: string;
  // How to run this runnerbox again, for the commands init prints and the service: node, then runnerbox.js.
  self: { node: string; file: string };
  // Where `up` and `serve` keep their state: the slots' state.json and serve's registrar socket.
  stateDir: string;
  // Where the runner image's Dockerfiles come from.
  images: { base: ImageSource; dev: ImageSource };
  // The answers once the questions step has them; steps after it may rely on them.
  answers: () => Promise<Answers>;
};

// One thing init does. `done` reads the machine, so running init again skips what's finished and
// continues with the rest.
//
// A quick step runs as soon as it's reached. A long one (it has `minutes`) is prepared first, which
// shows what it'll run and asks, and runs later with the other long steps, so every question comes
// before the part that takes a while. With --print, quick steps still run, since they only write
// files, and long ones list their commands instead.
export type InitStep = {
  id: string;
  title: string;
  // `queued` holds the long steps before this one that will run, so a step can tell its work is
  // about to be undone, as images are by a VM made again.
  done: (context: InitContext, queued: ReadonlySet<string>) => Promise<boolean>;
  run: (context: InitContext) => Promise<void>;
} & (
  | { minutes?: never }
  | {
      // How long it usually takes, as [least, most].
      minutes: readonly [number, number];
      // Shows what it'll run and asks. False means the person said no, and init stops before any of it.
      prepare: (context: InitContext) => Promise<boolean>;
      print: (context: InitContext) => Promise<string[]>;
    }
);
