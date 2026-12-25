import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import { RefusedToRegister } from "../launcher/refused-to-register.ts";

const ALL_BRIDGES = "/proc/sys/net/bridge/bridge-nf-call-iptables";

type Look = { read: (path: string) => Promise<string>; route: (address: string) => Promise<string> };

const host: Look = {
  read: (path) => readFile(path, "utf8"),
  route: async (address) => (await promisify(execFile)("ip", ["-o", "route", "get", address])).stdout,
};

// libvirt's network filter sees traffic between guests on a bridge only while br_netfilter passes
// it to iptables: for every bridge, or for the VM's own, which leaves other bridges alone. Without
// either the VM's filter drops nothing, so `up` checks on the host before every registration.
export async function checkBridgeFilter(vmAddress: string, look: Look = host) {
  const setting = (path: string) => look.read(path).then((text) => text.trim(), () => null);
  const all = await setting(ALL_BRIDGES);
  if (all === "1") return;
  const bridge = all === null ? undefined : /\bdev ([\w.-]+)/.exec(await look.route(vmAddress).catch(() => ""))?.[1];
  if (bridge && (await setting(`/sys/class/net/${bridge}/bridge/nf_call_iptables`)) === "1") return;
  const why = all === null ? "br_netfilter isn't loaded" : `bridged traffic${bridge ? ` on ${bridge}` : ""} skips iptables`;
  throw new RefusedToRegister(`The VM's firewall blocks nothing: ${why}. Run: runnerbox setup fix vm-tools`);
}
