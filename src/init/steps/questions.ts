import { REPO_NAME } from "../../github/github-client.ts";
import { type Answers, readAnswers, writeAnswers } from "../answers.ts";
import { InitStop } from "../init-stop.ts";
import type { InitContext, InitStep } from "../init-step.ts";
import type { Prompter } from "../prompter.ts";
import { loadVmConfig } from "../../vm/vm-config.ts";
import { madeFiles } from "../made.ts";
import { ownedVm } from "../owned-vm.ts";
import { readMachine } from "../read-machine.ts";
import { repoFromRemote } from "../scope-from-git.ts";
import { JOB_SIZE_NAMES, type JobSize, type Machine, maxSlots, sizeChoices, sizingReason, suggestedSize } from "../sizing.ts";
import { refusePublicRepo } from "./public-repo.ts";

// Answers from the command line. On a first run they're suggestions, which `--yes` takes as they
// are; once answers are saved, a flag that differs replaces the saved answer.
export type Suggestions = { scope?: string | undefined; label?: string | undefined; size?: string | undefined; slots?: string | undefined };

const ORG = /^[A-Za-z0-9-]{1,39}$/;
// Says what the jobs need without naming the machine, which a public workflow file would show.
const DEFAULT_LABEL = "linux-box";

// Each answer's check: the value, or why not in a sentence.
const parseScope = (answer: string): Answers["scope"] | string => {
  if (REPO_NAME.test(answer)) return { repo: answer };
  if (ORG.test(answer)) return { org: answer };
  return "Give a repository as owner/name, or an org's name alone for all of its repositories.";
};
const parseLabel = (answer: string): { label: string } | string => (/^[\w.-]{1,100}$/.test(answer) ? { label: answer } : "A label is letters, digits, dots, dashes and underscores.");
const parseSize = (machine: Machine) => (answer: string): { size: JobSize } | string => {
  const named = JOB_SIZE_NAMES.find((each) => each === answer);
  if (!named) return `One of ${JOB_SIZE_NAMES.join(", ")}.`;
  return maxSlots(machine, named) > 0 ? { size: named } : `A ${named} job doesn't fit here. ${sizingReason(machine, named)}`;
};
const parseSlots = (most: number) => (answer: string): { slots: number } | string => {
  const count = Number(answer);
  return Number.isInteger(count) && count >= 1 && count <= most ? { slots: count } : `A whole number from 1 to ${most}.`;
};

const scopeText = (scope: Answers["scope"]) => ("repo" in scope ? scope.repo : scope.org);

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

const scopeSuggestion = async ({ system }: InitContext, given?: string) => {
  if (given) return given;
  const { code, stdout } = await system.run("git", ["remote", "get-url", "origin"]);
  return code === 0 ? (repoFromRemote(stdout) ?? "") : "";
};

async function machineOf({ probe }: InitContext) {
  const machine = await readMachine(probe);
  if (!machine) throw new InitStop("Couldn't read this machine's memory, CPUs or free disk, so there's nothing to size jobs by.");
  return machine;
}

// A VM init made would be made again at a new size, so its disk counts as free for sizing.
async function withOwnDisk(context: InitContext, machine: Machine): Promise<Machine> {
  if ((await ownedVm(context.paths))?.state !== "made") return machine;
  const { diskGiB } = await loadVmConfig(context.paths.vmConfig);
  return { ...machine, diskFreeGiB: machine.diskFreeGiB + diskGiB };
}

// The flags that differ from the saved answers, with their checked values. A flag that doesn't
// pass its check stops init, saying why.
async function overrides(context: InitContext, saved: Answers, suggestions: Suggestions) {
  const take = <T>(flag: string | undefined, name: string, parse: (answer: string) => T | string) => {
    if (flag === undefined) return null;
    const parsed = parse(flag);
    if (typeof parsed === "string") throw new InitStop(`--${name} ${flag}: ${parsed}`);
    return parsed;
  };
  const scope = suggestions.scope !== undefined && suggestions.scope !== scopeText(saved.scope) ? take(suggestions.scope, "repo or --org", parseScope) : null;
  const label = suggestions.label !== undefined && suggestions.label !== saved.label ? take(suggestions.label, "label", parseLabel) : null;
  const changesSize = (suggestions.size !== undefined && suggestions.size !== saved.size) || (suggestions.slots !== undefined && suggestions.slots !== String(saved.slots));
  if (!scope && !label && !changesSize) return null;
  const machine = changesSize ? await withOwnDisk(context, await machineOf(context)) : null;
  const size = machine ? (take(suggestions.size ?? saved.size, "size", parseSize(machine))?.size ?? saved.size) : saved.size;
  // A new size without --slots keeps the saved count, or as many as now fit.
  const slots = machine ? (take(suggestions.slots ?? String(Math.min(saved.slots, maxSlots(machine, size))), "slots", parseSlots(maxSlots(machine, size)))?.slots ?? saved.slots) : saved.slots;
  return { ...saved, ...(scope ? { scope } : {}), ...(label ?? {}), size, slots };
}

async function askAll(context: InitContext, suggestions: Suggestions): Promise<Answers> {
  const { prompter } = context;
  const scope = await askUntil(prompter, "Which repository's jobs run here? owner/name, or an org's name for all of its repositories:", await scopeSuggestion(context, suggestions.scope), parseScope);
  const { label } = await askUntil(prompter, "The label workflows ask for in runs-on:", suggestions.label ?? DEFAULT_LABEL, parseLabel);
  const machine = await machineOf(context);
  const fits = suggestedSize(machine);
  if (!fits) throw new InitStop(`${sizingReason(machine, "small")} That's too little for a VM with even one small job.`);
  prompter.say(sizingReason(machine, fits));
  const { size } = await askUntil(prompter, `How big is one job? ${sizeChoices()}:`, suggestions.size ?? fits, parseSize(machine));
  const most = maxSlots(machine, size);
  if (size !== fits) prompter.say(sizingReason(machine, size));
  const { slots } = await askUntil(prompter, `How many jobs at once? 1 to ${most}:`, suggestions.slots ?? String(most), parseSlots(most));
  return { v: 1, scope, label, size, slots };
}

// The four questions: whose jobs, which label, how big and how many. Answers are saved only once
// they pass, a public repository included, so a refused one is asked again next time.
export const questions = (suggestions: Suggestions): InitStep => ({
  id: "questions",
  title: "Questions",
  done: async (context) => {
    const saved = await readAnswers(context.paths.answers);
    return saved !== null && (await overrides(context, saved, suggestions)) === null;
  },
  run: async (context) => {
    const { paths, prompter, system } = context;
    const saved = await readAnswers(paths.answers);
    const answers = saved ? await overrides(context, saved, suggestions) : await askAll(context, suggestions);
    if (!answers) return;
    await refusePublicRepo(answers.scope, system.fetch);
    await writeAnswers(paths.answers, answers);
    await madeFiles(paths.made, paths.answers);
    prompter.say(saved ? `The flags replace answers saved in ${paths.answers}.` : `Saved to ${paths.answers}. Delete it to answer again.`);
  },
});
