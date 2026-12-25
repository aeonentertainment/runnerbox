import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { metaData, NETWORK_CONFIG, userData } from "./cloud-init.ts";
import { createScript } from "./create-script.ts";
import { filterName, knownFilterXml, networkFilterXml } from "./network-filter.ts";
import { updateFilterScript } from "./update-filter-script.ts";
import type { VmConfig } from "./vm-config.ts";

const PUBLIC_KEY = /^(ssh-ed25519|ecdsa-sha2-nistp\d+|ssh-rsa) [A-Za-z0-9+/=]+( [^\n]*)?$/;

// What `vm render` writes, by path under its folder.
export async function vmFiles(config: VmConfig) {
  const sshPublicKey = (await readFile(config.sshPublicKeyFile, "utf8")).trim();
  if (!PUBLIC_KEY.test(sshPublicKey)) throw new Error(`${config.sshPublicKeyFile} isn't one SSH public key.`);
  return {
    "seed/user-data": userData(config, sshPublicKey),
    "seed/meta-data": metaData(config),
    "seed/network-config": NETWORK_CONFIG,
    "filter.xml": networkFilterXml(config),
    // The rules update-filter.sh may replace without asking. See src/vm/unknown-rules.ts.
    "known.xml": knownFilterXml(`${filterName(config.name)}-known`, networkFilterXml(config)),
    "create.sh": createScript(config),
    "update-filter.sh": updateFilterScript(config),
  };
}

// Writes everything needed to build the VM, or update its filter, into `outDir`. Nothing runs until
// you run create.sh or update-filter.sh.
export async function renderVm(config: VmConfig, outDir: string) {
  const files = await vmFiles(config);
  await mkdir(join(outDir, "seed"), { recursive: true });
  for (const [path, contents] of Object.entries(files)) await writeFile(join(outDir, path), contents);
  for (const script of ["create.sh", "update-filter.sh"]) await chmod(join(outDir, script), 0o755);
  return Object.keys(files);
}
