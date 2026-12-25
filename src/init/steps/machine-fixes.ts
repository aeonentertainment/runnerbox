import { FIXES } from "../../setup/fixes.ts";
import { fixCommand, neededRootFixes, rootFixesScript } from "../../setup/root-fixes.ts";
import type { InitContext, InitStep } from "../init-step.ts";

const needed = async ({ checkMachine }: InitContext) => neededRootFixes(await checkMachine());

// The fixes `setup check` names that need root, as `setup fix --needed` runs them: one script
// under one sudo. The script that runs is the one shown, even if the machine changed in between.
export function machineFixes(): InitStep {
  let shown: string | null = null;
  return {
    id: "machine-fixes",
    title: "Fix this machine as root",
    minutes: [2, 6],
    done: async (context) => (await needed(context)).length === 0,
    prepare: async (context) => {
      const ids = await needed(context);
      const { prompter, probe } = context;
      const script = rootFixesScript(ids, probe.user);
      prompter.say(`This machine needs ${ids.length === 1 ? "a fix" : "fixes"} that run as root:`);
      for (const id of ids) prompter.say(`  ${FIXES[id].title}`);
      prompter.say(`\nThe script, exactly as sudo will run it:\n\n${script}`);
      if (!(await prompter.confirm("Run it as root when the questions are done?", true))) return false;
      shown = script;
      await context.system.authorizeRoot();
      return true;
    },
    run: async (context) => {
      if (shown === null) throw new Error("The fixes ran without being shown first.");
      const code = await context.system.runAsRoot(shown);
      if (code !== 0) throw new Error(`The fixes stopped with exit code ${code}. Their output is above.`);
      const left = await needed(context);
      if (left.length > 0) throw new Error(`${left.join(", ")} still needed after the fixes ran.`);
    },
    print: async ({ self }) => [`# Fix this machine as root. --print shows the script first.\n${fixCommand(self.node, self.file, "--needed")}`],
  };
}
