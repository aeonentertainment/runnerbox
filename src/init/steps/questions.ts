import { REPO_NAME } from "../../github/github-client.ts";
import { type Answers, readAnswers, writeAnswers } from "../answers.ts";
import { InitStop } from "../init-stop.ts";
import type { InitContext, InitStep } from "../init-step.ts";
import type { Prompter } from "../prompter.ts";
import { readMachine } from "../read-machine.ts";
import { repoFromRemote } from "../scope-from-git.ts";
import { JOB_SIZE_NAMES, maxSlots, sizingReason, suggestedSize } from "../sizing.ts";

// Suggestions from the command line, which `--yes` takes as they are.
export type Suggestions = { scope?: string | undefined; label?: string | undefined; size?: string | undefined; slots?: string | undefined };

const ORG = /^[A-Za-z0-9-]{1,39}$/;
// Says what the jobs need without naming the machine, which a public workflow file would show.
const DEFAULT_LABEL = "linux-box";

// Asks until `parse` accepts an answer. An answer that can't change, such as a suggestion taken
// by --yes or a pipe that ended, stops init instead of asking forever.
async function askUntil<T>(prompter: Prompter, question: string, suggested: string, parse: (answer: string) => T | string) {
  for (let tries = 0; tries < 3; tries++) {
    const parsed = parse(await prompter.ask(question, suggested));
    if (typeof parsed !== "string") return parsed;
    prompter.say(parsed);
  }
  throw new InitStop(`No usable answer to "${question}". Run init again, or pass it on the command line.`);
}

const parseScope = (answer: string): Answers["scope"] | string => {
  if (REPO_NAME.test(answer)) return { repo: answer };
  if (ORG.test(answer)) return { org: answer };
  return "Give a repository as owner/name, or an org's name alone for all of its repositories.";
};

const scopeSuggestion = async ({ system }: InitContext, given?: string) => {
  if (given) return given;
  const { code, stdout } = await system.run("git", ["remote", "get-url", "origin"]);
  return code === 0 ? (repoFromRemote(stdout) ?? "") : "";
};

// The four questions: whose jobs, which label, how big and how many. A second run reads the
// answers from the file instead of asking.
export const questions = (suggestions: Suggestions): InitStep => ({
  id: "questions",
  title: "Questions",
  done: async ({ paths }) => (await readAnswers(paths.answers)) !== null,
  run: async (context) => {
    const { prompter, probe, paths } = context;
    const scope = await askUntil(prompter, "Which repository's jobs run here? owner/name, or an org's name for all of its repositories:", await scopeSuggestion(context, suggestions.scope), parseScope);
    const label = await askUntil(prompter, "The label workflows ask for in runs-on:", suggestions.label ?? DEFAULT_LABEL, (answer) =>
      /^[\w.-]{1,100}$/.test(answer) ? { label: answer } : "A label is letters, digits, dots, dashes and underscores.",
    );

    const machine = await readMachine(probe);
    if (!machine) throw new InitStop("Couldn't read this machine's memory, CPUs or free disk, so there's nothing to size jobs by.");
    const fits = suggestedSize(machine);
    if (!fits) throw new InitStop(`${sizingReason(machine, "small")} That's too little for a VM with even one small job.`);
    prompter.say(sizingReason(machine, fits));
    const { size } = await askUntil(prompter, `How big is one job? ${JOB_SIZE_NAMES.join(", ")}:`, suggestions.size ?? fits, (answer) => {
      const named = JOB_SIZE_NAMES.find((each) => each === answer);
      if (!named) return `One of ${JOB_SIZE_NAMES.join(", ")}.`;
      return maxSlots(machine, named) > 0 ? { size: named } : `A ${named} job doesn't fit here. ${sizingReason(machine, named)}`;
    });
    const most = maxSlots(machine, size);
    if (size !== fits) prompter.say(sizingReason(machine, size));
    const { slots } = await askUntil(prompter, `How many jobs at once? 1 to ${most}:`, suggestions.slots ?? String(most), (answer) => {
      const count = Number(answer);
      return Number.isInteger(count) && count >= 1 && count <= most ? { slots: count } : `A whole number from 1 to ${most}.`;
    });

    await writeAnswers(paths.answers, { v: 1, scope, label: label.label, size, slots });
    prompter.say(`Saved to ${paths.answers}. Delete it to answer again.`);
  },
});
