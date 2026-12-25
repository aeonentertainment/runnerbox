import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import serverPackage from "../../apps/server/package.json" with { type: "json" };
import { releaseRepository } from "../../apps/server/src/update/releaseRepository.ts";
import { loadLauncherConfig } from "../launcher/launcher-config.ts";
import { checkMachine } from "../setup/check-machine.ts";
import { createLocalProbe } from "../setup/probe.ts";
import { loadVmConfig } from "../vm/vm-config.ts";
import { readAnswers } from "./answers.ts";
import { imageSource } from "./image-source.ts";
import { initPaths } from "./init-paths.ts";
import type { InitContext } from "./init-step.ts";
import { createLocalSystem } from "./local-system.ts";
import { manualSteps } from "./manual-steps.ts";
import { runInit } from "./run-init.ts";
import { initSteps } from "./init-steps.ts";
import { createTerminalPrompter } from "./terminal-prompter.ts";

export const INIT_USAGE = `Usage: runnerbox init [--print] [--yes] [--repo <owner/name> | --org <name>] [--label <label>] [--size small|medium|large] [--slots <n>]

Sets this Ubuntu machine up to run one repository's or org's jobs in a VM, asking at most four
questions first. Run it again after a failure or Ctrl-C, and it continues where it stopped.
  --print  Write the config files and list the commands to run, without running any.
  --yes    Take every suggestion and say yes to every question. Secrets still come from stdin.`;

// `runnerbox init`, for the CLI. Questions and progress go to stderr; --print's commands to stdout.
export async function runInitCommand(args: string[]) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      print: { type: "boolean", default: false },
      yes: { type: "boolean", default: false },
      repo: { type: "string" },
      org: { type: "string" },
      label: { type: "string" },
      size: { type: "string" },
      slots: { type: "string" },
      help: { type: "boolean", default: false },
    },
  });
  if (values.help || positionals.length > 0) return console.log(INIT_USAGE);
  if (process.getuid?.() === 0) throw new Error("Run init as the user the runners run as, not as root. It asks sudo for root itself.");
  if (values.repo && values.org) throw new Error("Pass --repo or --org, not both.");

  const home = homedir();
  const paths = initPaths(home);
  const prompter = createTerminalPrompter({ input: process.stdin, output: process.stderr, yes: values.yes });
  const self = { node: process.execPath, file: process.argv[1] ?? "runnerbox.js" };
  const answers = async () => {
    const saved = await readAnswers(paths.answers);
    if (!saved) throw new Error(`${paths.answers} is missing, though the questions ran.`);
    return saved;
  };
  const probe = createLocalProbe();
  const context: InitContext = { paths, prompter, probe, checkMachine: () => checkMachine(probe, home), system: createLocalSystem(prompter, process.stdin), self, answers };
  const steps = initSteps({ scope: values.repo ?? values.org, label: values.label, size: values.size, slots: values.slots });

  const commands = await runInit(steps, context, { print: values.print }).finally(() => prompter.close());
  const { network } = await loadVmConfig(paths.vmConfig);
  const checkout = fileURLToPath(new URL("../..", import.meta.url));
  const base = imageSource({ release: releaseRepository, version: serverPackage.version, checkout }, "");
  const config = await loadLauncherConfig(paths.runnerConfig);
  const label = config.runners[0]?.label ?? (await answers()).label;
  const rest = [...commands, ...manualSteps(paths, { scope: config.scope, label }, network.address, self, base)];
  if (values.print) return console.log(rest.join("\n\n"));
  prompter.say(`\nThis machine and its files are ready. The rest is by hand:\n\n${rest.join("\n\n")}`);
}
