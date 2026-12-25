import { mkdir } from "node:fs/promises";
import { fileExists } from "../file-exists.ts";
import type { InitStep } from "../init-step.ts";
import { madeFiles } from "../made.ts";

// The key `up` logs in to the VM with. An existing key is kept, so the VM made with it still lets it in.
export const vmKey: InitStep = {
  id: "vm-key",
  title: "Make the key that logs in to the VM",
  done: async ({ paths }) => (await fileExists(paths.key)) && (await fileExists(`${paths.key}.pub`)),
  run: async ({ paths, system }) => {
    await mkdir(paths.config, { recursive: true, mode: 0o700 });
    const { code, stderr } = await system.run("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", "runnerbox-vm", "-f", paths.key]);
    if (code !== 0) throw new Error(`ssh-keygen exited with ${code}: ${stderr.trim()}`);
    await madeFiles(paths.made, paths.key, `${paths.key}.pub`);
  },
};
