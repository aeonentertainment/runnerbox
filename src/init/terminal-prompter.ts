import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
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
  const piped = input.isTTY ? null : createInterface({ input })[Symbol.asyncIterator]();
  // A pipe that ends answers every remaining question with its suggestion.
  const nextLine = async () => (piped ? ((await piped.next()).value ?? "") : "");

  const line = async (question: string) => {
    if (piped) {
      output.write(question);
      const answer = await nextLine();
      output.write("\n");
      return answer.trim();
    }
    // One interface per question, closed before anything else reads the terminal, such as sudo.
    const reader = createInterface({ input, output });
    const answer = await new Promise<string>((resolve) => reader.question(question, resolve));
    reader.close();
    return answer.trim();
  };

  return {
    say: (text) => void output.write(`${text}\n`),
    ask: async (question, suggested) => (yes ? suggested : (await line(`${question} [${suggested}] `)) || suggested),
    confirm: async (question, suggested) => {
      if (yes) return true;
      const answer = (await line(`${question} [${suggested ? "Y/n" : "y/N"}] `)).toLowerCase();
      return answer === "" ? suggested : answer === "y" || answer === "yes";
    },
    secret: async (question) => {
      output.write(question);
      const answer = piped ? await nextLine() : await hiddenLine(input);
      output.write("\n");
      return answer.trim();
    },
  };
}

// A line typed with nothing echoed. Ctrl-C exits as it would anywhere else.
function hiddenLine(input: Input) {
  return new Promise<string>((resolve) => {
    let typed = "";
    input.setRawMode?.(true);
    input.resume();
    const onData = (chunk: Buffer) => {
      for (const char of chunk.toString("utf8")) {
        if (char === "\u0003") {
          input.setRawMode?.(false);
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
