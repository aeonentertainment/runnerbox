// How init talks to the person running it. The terminal's is in terminal-prompter.ts; tests hand
// in their own, so every question can be answered without a terminal.
export type Prompter = {
  say: (line: string) => void;
  // A free answer, or `suggested` when the answer is empty.
  ask: (question: string, suggested: string) => Promise<string>;
  confirm: (question: string, suggested: boolean) => Promise<boolean>;
  // An answer that isn't shown as it's typed, such as a token.
  secret: (question: string) => Promise<string>;
  // Whether every question is taken as yes without asking, as with --yes.
  unattended: boolean;
  // Stops reading input, so a finished run exits even with a pipe left open.
  close: () => void;
};
