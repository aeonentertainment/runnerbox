import type { Probe } from "../setup/probe.ts";
import type { SetupStep } from "../setup/setup-check.ts";
import type { Answers } from "./answers.ts";
import type { InitPaths } from "./init-paths.ts";
import type { Prompter } from "./prompter.ts";

// What steps do to the machine beyond reading it, so tests run them against stand-ins.
export type InitSystem = {
  // Runs a command as this user and returns its exit code and output.
  run: (command: string, args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;
  // Asks for sudo now, while questions are still being asked, so the long part runs without one.
  authorizeRoot: () => Promise<void>;
  // Runs a script as root through sudo and returns its exit code.
  runAsRoot: (script: string) => Promise<number>;
  fetch: typeof fetch;
};

export type InitContext = {
  paths: InitPaths;
  prompter: Prompter;
  // Reads the machine's memory, CPUs and disk for sizing.
  probe: Probe;
  // What `runnerbox setup check` reports now.
  checkMachine: () => Promise<SetupStep[]>;
  system: InitSystem;
  // How to run this runnerbox again, for the commands init prints: node, then runnerbox.js.
  self: { node: string; file: string };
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
  done: (context: InitContext) => Promise<boolean>;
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
