import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { InitStop } from "./init-stop.ts";
import type { Prompter } from "./prompter.ts";

// What's used of stdin: a terminal has raw mode, for typing a secret unseen.
type Input = Readable & { isTTY?: boolean; setRawMode?: (mode: boolean) => unknown };

type Options = {
  input: Input;
  output: Writable;
  // Takes every suggestion and says yes to every question, so only secrets are read.
  yes: boolean;
};

// Asks in a terminal, or reads one line per question from a pipe, where an empty line takes the
// suggestion. Questions and progress go to `output`, which is stderr, so stdout stays for --print.
export function createTerminalPrompter({ input, output, yes }: Options): Prompter {
  const lines = input.isTTY ? null : createInterface({ input });
  const piped = lines?.[Symbol.asyncIterator]();
  // A pipe that ended gives null: a suggestion stands, but nothing counts as a yes.
  const nextLine = async () => (piped ? ((await piped.next()).value ?? null) : null);

  const line = async (question: string): Promise<string | null> => {
    if (piped) {
      output.write(question);
      const answer = await nextLine();
      output.write("\n");
      return answer?.trim() ?? null;
    }
    // One interface per question, closed before anything else reads the terminal, such as sudo.
    const reader = createInterface({ input, output });
    reader.on("SIGINT", () => {
      output.write("\nStopped at a question. Nothing after it ran; run init again to go on.\n");
      process.exit(130);
    });
    const answer = await new Promise<string>((resolve) => reader.question(question, resolve));
    reader.close();
    return answer.trim();
  };

  return {
    say: (text) => void output.write(`${text}\n`),
    ask: async (question, suggested) => (yes ? suggested : (await line(`${question} [${suggested}] `)) || suggested),
    confirm: async (question, suggested) => {
      if (yes) return true;
      const answer = await line(`${question} [${suggested ? "Y/n" : "y/N"}] `);
      if (answer === null) throw new InitStop(`The input ended before an answer to "${question}", and that's never taken as a yes.`);
      if (answer === "") return suggested;
      return ["y", "yes"].includes(answer.toLowerCase());
    },
    secret: async (question) => {
      output.write(question);
      const answer = piped ? await nextLine() : await hiddenLine(input, output);
      output.write("\n");
      return answer?.trim() ?? "";
    },
    unattended: yes,
    close: () => lines?.close(),
  };
}

// A line typed with nothing echoed. Ctrl-C exits as it would anywhere else.
function hiddenLine(input: Input, output: Writable) {
  return new Promise<string>((resolve) => {
    let typed = "";
    input.setRawMode?.(true);
    input.resume();
    const onData = (chunk: Buffer) => {
      for (const char of chunk.toString("utf8")) {
        if (char === "\u0003") {
          input.setRawMode?.(false);
          output.write("\nStopped at a question. Nothing after it ran; run init again to go on.\n");
          process.exit(130);
        }
        if (char === "\r" || char === "\n") {
          input.off("data", onData);
          input.setRawMode?.(false);
          input.pause();
          return resolve(typed);
        }
        typed = char === "\u007f" || char === "\b" ? typed.slice(0, -1) : typed + char;
      }
    };
    input.on("data", onData);
  });
}
