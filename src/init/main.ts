import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import serverPackage from "../../apps/server/package.json" with { type: "json" };
import { releaseRepository } from "../../apps/server/src/update/releaseRepository.ts";
import { shellQuote } from "../launcher/docker-command.ts";
import { loadLauncherConfig } from "../launcher/launcher-config.ts";
import { registrarSocketPath } from "../registrar/protocol.ts";
import { checkMachine } from "../setup/check-machine.ts";
import { createLocalProbe } from "../setup/probe.ts";
import { stateDir } from "../tracking/state-dir.ts";
import { readAnswers } from "./answers.ts";
import { imageSource } from "./image-source.ts";
import { initPaths } from "./init-paths.ts";
import type { InitContext } from "./init-step.ts";
import { initSteps } from "./init-steps.ts";
import { sessionHasLibvirt } from "./libvirt-group.ts";
import { createLocalSystem } from "./local-system.ts";
import { runInit } from "./run-init.ts";
import { SERVICE } from "./service-unit.ts";
import { createTerminalPrompter } from "./terminal-prompter.ts";
import { undoInit } from "./undo.ts";

export const INIT_USAGE = `Usage: runnerbox init [--print] [--yes] [--repo <owner/name> | --org <name>] [--label <label>] [--size small|medium|large] [--slots <n>]
       runnerbox init --undo

Sets this Ubuntu machine up to run one repository's or org's jobs in a VM: it checks the machine,
asks at most four questions and for a token, shows each script before running it, then builds the
VM and its image and starts the runners as a service. Run it again after a failure or Ctrl-C, and
it continues where it stopped.
  --print  Write the config files and list the commands to run, without running any.
  --yes    Take every suggestion and say yes to every question. Secrets still come from stdin, a
           line each, in the order they're needed: without a terminal, the sudo password when a
           fix needs root (an empty line if sudo needs none), then the token unless serve's App
           reaches the org.
  --undo   List what init made that's still here, and remove it after asking.`;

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
      undo: { type: "boolean", default: false },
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
  const state = stateDir();
  const checkout = fileURLToPath(new URL("../..", import.meta.url));
  const release = { release: releaseRepository, version: serverPackage.version, checkout };
  const system = createLocalSystem(prompter, process.stdin, registrarSocketPath(state));
  const context: InitContext = {
    paths,
    prompter,
    probe,
    checkMachine: () => checkMachine(probe, home),
    system,
    home,
    self,
    stateDir: state,
    images: { base: imageSource(release, ""), dev: imageSource(release, "dev") },
    answers,
  };
  if (values.undo) return undoInit(context);

  const steps = initSteps({ scope: values.repo ?? values.org, label: values.label, size: values.size, slots: values.slots });
  const commands = await runInit(steps, context, { print: values.print }).finally(() => prompter.close());
  if (values.print) return console.log(commands.join("\n\n"));

  // The config's label, which is the answer's unless the config was kept as it was.
  const config = await loadLauncherConfig(paths.runnerConfig);
  const label = config.runners[0]?.label ?? (await answers()).label;
  prompter.say(`\nA runner is listening. Put this in a workflow's job:\n\n  runs-on: ${label}\n`);
  prompter.say(`Stop the runners, letting busy jobs finish: systemctl --user stop ${SERVICE}`);
  prompter.say(`Remove what init set up: ${shellQuote(self.node)} ${shellQuote(self.file)} init --undo`);
  if (!(await sessionHasLibvirt(context))) {
    prompter.say("This login, and the service manager that started with it, came before you joined the libvirt group, so up can't ask libvirt about the VM's filter until you log in again or restart. Jobs run meanwhile.");
  }
}
