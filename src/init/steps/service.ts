import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { fileExists } from "../file-exists.ts";
import type { InitContext, InitStep } from "../init-step.ts";
import { dropIn, SERVICE, servicePaths, UNIT_TEMPLATE } from "../service-unit.ts";

const drops = (context: InitContext) => dropIn(context.self, context.paths.runnerConfig);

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
  done: async (context) => {
    const { dropIn: path } = servicePaths(context.paths.units);
    const current = await readFile(path, "utf8").catch(() => null);
    return current === drops(context) && (await systemctl(context, "is-active", SERVICE)) === "active";
  },
  prepare: async ({ self, home, prompter }) => {
    // A version manager keeps Node under the home folder, per version.
    if (self.node.startsWith(`${home}/`)) prompter.say(`The service will run ${self.node}. That's inside your home folder, as a version manager installs Node, so removing that Node version stops the service.`);
    return true;
  },
  run: async (context) => {
    const { template, dropIn: path } = servicePaths(context.paths.units);
    if (!(await fileExists(template))) {
      await mkdir(dirname(template), { recursive: true });
      await writeFile(template, UNIT_TEMPLATE);
    }
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, drops(context));
    await systemctl(context, "daemon-reload");
    await systemctl(context, "enable", SERVICE);
    // A restart, not a start, so a service already running picks up the drop-in.
    await systemctl(context, "restart", SERVICE);
  },
  print: async (context) => {
    const { template, dropIn: path } = servicePaths(context.paths.units);
    return [`# Run the runners as a service: deploy/runnerbox@.service as ${template}, then this as ${path}:\n${drops(context).replace(/^/gm, "#   ")}\nsystemctl --user daemon-reload && systemctl --user enable --now ${SERVICE}`];
  },
};
