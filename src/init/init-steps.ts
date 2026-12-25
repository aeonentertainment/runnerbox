import type { InitStep } from "./init-step.ts";
import { createVm } from "./steps/create-vm.ts";
import { devQuestion } from "./steps/dev-question.ts";
import { github } from "./steps/github.ts";
import { baseImage, devImage } from "./steps/images.ts";
import { runnerListening } from "./steps/listening.ts";
import { machineCheck } from "./steps/machine-check.ts";
import { machineFixes } from "./steps/machine-fixes.ts";
import { publicRepo } from "./steps/public-repo.ts";
import { questions, type Suggestions } from "./steps/questions.ts";
import { runnerConfig } from "./steps/runner-config.ts";
import { service } from "./steps/service.ts";
import { vmConfig } from "./steps/vm-config.ts";
import { vmKey } from "./steps/vm-key.ts";
import { vmRender } from "./steps/vm-render.ts";

// Every step, in order. Long ones are only prepared where they stand and run after the last quick
// one, so the questions, the token, each script's yes and the dev image all come before the wait.
export const initSteps = (suggestions: Suggestions): ReadonlyArray<InitStep> => [
  machineCheck,
  machineFixes(),
  questions(suggestions),
  publicRepo,
  github,
  vmKey,
  vmConfig,
  vmRender,
  createVm,
  devQuestion,
  runnerConfig,
  baseImage,
  devImage,
  service,
  runnerListening,
];
