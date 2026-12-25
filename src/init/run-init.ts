import type { InitContext, InitStep } from "./init-step.ts";
import { InitStop } from "./init-stop.ts";

type LongStep = Extract<InitStep, { minutes: readonly [number, number] }>;

const span = ([least, most]: readonly [number, number]) => (least === most ? `${least}` : `${least} to ${most}`);

// Runs every step that isn't done: quick ones as they come, long ones prepared on the way and run
// at the end, so every question is asked before the wait. Returns what --print lists, if printing.
export async function runInit(steps: ReadonlyArray<InitStep>, context: InitContext, { print }: { print: boolean }) {
  const { prompter } = context;
  const later: LongStep[] = [];
  const commands: string[] = [];
  const queued = new Set<string>();
  for (const step of steps) {
    if (await step.done(context, queued)) {
      prompter.say(`done  ${step.title}`);
      continue;
    }
    if (step.minutes === undefined) {
      prompter.say(`  ->  ${step.title}`);
      await step.run(context);
      continue;
    }
    if (print) {
      commands.push(...(await step.print(context)));
      continue;
    }
    if (!(await step.prepare(context))) throw new InitStop(`Stopped before "${step.title}", and none of it ran. Run init again when you're ready.`);
    later.push(step);
    queued.add(step.id);
  }
  if (print || later.length === 0) return commands;

  const total: [number, number] = [0, 0];
  for (const { minutes } of later) {
    total[0] += minutes[0];
    total[1] += minutes[1];
  }
  prompter.say(`\nThat's every question. The rest usually takes ${span(total)} minutes and asks nothing.`);
  for (const step of later) {
    prompter.say(`  ->  ${step.title}, usually ${span(step.minutes)} minutes`);
    try {
      await step.run(context);
    } catch (error) {
      // A stop is a reason, not a fault, and running again won't get past it on its own.
      if (error instanceof InitStop) throw new InitStop(`"${step.title}" stopped: ${error.message}`);
      throw new Error(`"${step.title}" failed: ${error instanceof Error ? error.message : error}\nRun runnerbox init again to continue from there.`);
    }
  }
  return commands;
}
