import { updateAnswers } from "../answers.ts";
import type { InitStep } from "../init-step.ts";

// Whether the VM gets runnerbox-dev too, which most repositories' jobs need.
export const devQuestion: InitStep = {
  id: "dev-question",
  title: "Ask about runnerbox-dev",
  done: async ({ answers }) => (await answers()).devImage !== undefined,
  run: async ({ prompter, paths }) => {
    prompter.say("runnerbox-dev adds what most repositories' jobs use to the base image: Node with pnpm, bun and EAS, Python with uv, Rust and cmake, Playwright's system libraries (not its browsers), gh and the AWS CLI.");
    prompter.say("It takes several GB more of the VM's disk, and usually 5 to 20 minutes more to build. Without it, jobs get the base image, and a project with other needs builds its own image FROM it.");
    const devImage = await prompter.confirm("Build runnerbox-dev and run jobs on it?", true);
    await updateAnswers(paths.answers, { devImage });
  },
};
