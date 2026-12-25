import { execFile, spawn } from "node:child_process";
import { Readable } from "node:stream";
import { runFix } from "../setup/run-fix.ts";
import type { InitSystem } from "./init-step.ts";
import type { Prompter } from "./prompter.ts";

// The real machine. In a terminal sudo asks for itself; from a pipe, the sudo password is the next
// line, as `setup fix` takes it, read once and kept only in memory for this run.
export function createLocalSystem(prompter: Prompter, input: NodeJS.ReadStream): InitSystem {
  let password: string | null = null;
  return {
    run: (command, args) =>
      new Promise((resolve) =>
        execFile(command, args, { maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
          const code = error === null ? 0 : typeof error.code === "number" ? error.code : 127;
          resolve({ code, stdout, stderr });
        }),
      ),
    authorizeRoot: async () => {
      if (input.isTTY) {
        const code = await new Promise<number>((resolve) => spawn("sudo", ["-v"], { stdio: "inherit" }).once("exit", (exit) => resolve(exit ?? 1)).once("error", () => resolve(127)));
        if (code !== 0) throw new Error("sudo didn't accept the password, so nothing that needs root can run.");
        return;
      }
      password ??= await prompter.secret("sudo password, or an empty line if sudo needs none: ");
    },
    runAsRoot: (script) => runFix({ script, input: input.isTTY ? input : Readable.from([`${password ?? ""}\n`]) }),
    fetch,
  };
}
