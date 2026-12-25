import { join } from "node:path";
import { renderVm } from "../../vm/render-vm.ts";
import { loadVmConfig } from "../../vm/vm-config.ts";
import { fileExists } from "../file-exists.ts";
import type { InitStep } from "../init-step.ts";

// `runnerbox vm render`: the seed, the filter and create.sh, which nothing runs yet.
export const vmRender: InitStep = {
  id: "vm-render",
  title: "Render the VM's files",
  done: async ({ paths }) => fileExists(join(paths.vmDir, "create.sh")),
  run: async ({ paths }) => {
    await renderVm(await loadVmConfig(paths.vmConfig), paths.vmDir);
  },
};
