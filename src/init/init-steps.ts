import type { InitStep } from "./init-step.ts";
import { machineCheck } from "./steps/machine-check.ts";
import { machineFixes } from "./steps/machine-fixes.ts";
import { publicRepo } from "./steps/public-repo.ts";
import { questions, type Suggestions } from "./steps/questions.ts";
import { runnerConfig } from "./steps/runner-config.ts";
import { vmConfig } from "./steps/vm-config.ts";
import { vmKey } from "./steps/vm-key.ts";
import { vmRender } from "./steps/vm-render.ts";

// Every step, in order. The fixes come right after the check, but they're long, so they only run
// once the questions and files are done.
export const initSteps = (suggestions: Suggestions): ReadonlyArray<InitStep> => [
  machineCheck,
  machineFixes(),
  questions(suggestions),
  publicRepo,
  vmKey,
  vmConfig,
  vmRender,
  runnerConfig,
];
