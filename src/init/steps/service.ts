import { copyFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileExists } from "../file-exists.ts";
import type { InitContext, InitStep } from "../init-step.ts";
import { madeFiles, readMade, updateMade } from "../made.ts";
import { dropIn, SERVICE, servicePaths, UNIT_TEMPLATE } from "../service-unit.ts";

// Folders that get cleaned, or that a person tidies: a service mustn't run from one.
const passingFolders = ({ home }: InitContext) => [join(home, "Downloads"), tmpdir(), "/tmp", "/var/tmp"];

// The runnerbox.js the service runs: this one, or a lasting copy when this one sits in a folder
// like Downloads. A checkout's src/main.ts imports its neighbours, so it's never copied.
const serviceSelf = (context: InitContext) => {
  const { self, paths } = context;
  const passing = self.file.endsWith(".js") && passingFolders(context).some((folder) => self.file.startsWith(`${folder}/`));
  return { ...self, file: passing ? paths.lastingCli : self.file, copiedFrom: passing ? self.file : null };
};

const drops = (context: InitContext) => dropIn(serviceSelf(context), context.paths.runnerConfig);

// A lasting copy is the runnerbox.js running init now, so a newer download replaces it.
const copyIsCurrent = async (context: InitContext) => {
  const { file, copiedFrom } = serviceSelf(context);
  if (!copiedFrom) return true;
  const [copy, running] = await Promise.all([readFile(file).catch(() => null), readFile(copiedFrom)]);
  return copy !== null && copy.equals(running);
};

const systemctl = async ({ system }: InitContext, ...args: string[]) => {
  const { code, stdout, stderr } = await system.run("systemctl", ["--user", ...args]);
  if (code !== 0 && args[0] !== "is-active") throw new Error(`systemctl --user ${args.join(" ")} exited with ${code}: ${stderr.trim()}`);
  return stdout.trim();
};

// `up` as a user service that starts at boot, through linger, which the machine's fixes turn on.
// An existing template is kept; init's drop-in pins this node, runnerbox.js and config.
export const service: InitStep = {
  id: "service",
  title: "Start the runners as a service",
  minutes: [1, 1],
  // Started since its config and runnerbox.js last changed, so a new answer reaches what runs.
  done: async (context) => {
    const { paths } = context;
    const { dropIn: path } = servicePaths(paths.units);
    const started = (await readMade(paths.made)).service?.startedAt;
    const current = await readFile(path, "utf8").catch(() => null);
    if (started === undefined || current !== drops(context) || (await systemctl(context, "is-active", SERVICE)) !== "active") return false;
    const changed = await stat(paths.runnerConfig).then(({ mtimeMs }) => mtimeMs, () => Infinity);
    return changed <= Date.parse(started) && (await copyIsCurrent(context));
  },
  prepare: async (context) => {
    const { self, home, prompter } = context;
    // A version manager keeps Node under the home folder, per version.
    if (self.node.startsWith(`${home}/`)) prompter.say(`The service will run ${self.node}. That's inside your home folder, as a version manager installs Node, so removing that Node version stops the service.`);
    const { file, copiedFrom } = serviceSelf(context);
    if (copiedFrom) prompter.say(`${copiedFrom} is in a folder that gets cleaned, so the service runs a copy at ${file}.`);
    return true;
  },
  run: async (context) => {
    const { paths } = context;
    const { file, copiedFrom } = serviceSelf(context);
    if (copiedFrom) {
      await mkdir(dirname(file), { recursive: true });
      await copyFile(copiedFrom, file);
      await madeFiles(paths.made, file);
    }
    const { template, dropIn: path } = servicePaths(paths.units);
    const wroteTemplate = !(await fileExists(template));
    if (wroteTemplate) {
      await mkdir(dirname(template), { recursive: true });
      await writeFile(template, UNIT_TEMPLATE);
    }
    // Noted before it starts, so a later --undo stops it even if this run is cut short.
    await updateMade(paths.made, (made) => ({ ...made, service: { wroteTemplate: wroteTemplate || (made.service?.wroteTemplate ?? false), startedAt: new Date().toISOString() } }));
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, drops(context));
    await systemctl(context, "daemon-reload");
    await systemctl(context, "enable", SERVICE);
    // A restart, not a start, so a service already running picks up the drop-in and a new config.
    // Stopping drains it first: busy jobs finish.
    await systemctl(context, "restart", SERVICE);
  },
  print: async (context) => {
    const { template, dropIn: path } = servicePaths(context.paths.units);
    return [`# Run the runners as a service: deploy/runnerbox@.service as ${template}, then this as ${path}:\n${drops(context).replace(/^/gm, "#   ")}\nsystemctl --user daemon-reload && systemctl --user enable --now ${SERVICE}`];
  },
};
