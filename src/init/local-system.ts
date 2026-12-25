import { execFile, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { buildImages } from "../image/image-command.ts";
import { askServe } from "../registrar/serve-socket.ts";
import { runFix } from "../setup/run-fix.ts";
import type { InitSystem } from "./init-step.ts";
import type { Prompter } from "./prompter.ts";

// The real machine. In a terminal sudo asks for itself; from a pipe, the sudo password is the next
// line, as `setup fix` takes it, read once and kept only in memory for this run.
// `checkout` is where a runnerbox run from a checkout keeps its image folder.
export function createLocalSystem(prompter: Prompter, input: NodeJS.ReadStream, registrarSocket: string, checkout: string): InitSystem {
  let password: string | null = null;
  return {
    run: (command, args) =>
      new Promise((resolve) =>
        execFile(command, args, { maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
          const code = error === null ? 0 : typeof error.code === "number" ? error.code : 127;
          resolve({ code, stdout, stderr });
        }),
      ),
    stream: (command, args) =>
      new Promise((resolve) => {
        const tail: string[] = [];
        const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
        // Each line goes to stderr as it comes, and the last 20 are kept for a failure's message.
        for (const output of [child.stdout, child.stderr]) {
          createInterface({ input: output }).on("line", (line) => {
            process.stderr.write(`      ${line}\n`);
            tail.push(line);
            if (tail.length > 20) tail.shift();
          });
        }
        child.once("error", (error) => resolve({ code: 127, tail: [error.message] }));
        child.once("close", (code) => resolve({ code: code ?? 1, tail }));
      }),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: Date.now,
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
    askServe: (request) => askServe(registrarSocket, request),
    buildImages: (runnerConfig) => buildImages({ config: runnerConfig, replace: false, checkout }),
  };
}
