import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { renderVm, vmFiles } from "../../vm/render-vm.ts";
import { loadVmConfig } from "../../vm/vm-config.ts";
import type { InitStep } from "../init-step.ts";

// `runnerbox vm render`: the seed, the filter and create.sh, which nothing runs yet. Done while
// every file is what vm.json makes now.
export const vmRender: InitStep = {
  id: "vm-render",
  title: "Render the VM's files",
  done: async ({ paths }) => {
    const files = await vmFiles(await loadVmConfig(paths.vmConfig));
    for (const [path, contents] of Object.entries(files)) {
      if ((await readFile(join(paths.vmDir, path), "utf8").catch(() => null)) !== contents) return false;
    }
    return true;
  },
  run: async ({ paths }) => {
    await renderVm(await loadVmConfig(paths.vmConfig), paths.vmDir);
  },
};
