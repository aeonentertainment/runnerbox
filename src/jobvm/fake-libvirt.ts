import { jobPoolUuid } from "./job-pool.ts";
import type { Virsh } from "./virsh.ts";

type Domain = { disks: string[]; mark: string; running: boolean };

// A stand-in for libvirt in tests: pool `default` at /pool, holding the builder's disk and anything
// else the owner keeps, `runnerbox-box` once it's defined, domains with their disks and marks, and
// a builder named `builder`. `calls` keeps every call that changes something. `failing` makes
// commands fail, and `stuck` domains survive destroy. Nothing here reaches a real host.
export function fakeLibvirt({ room = 9 } = {}) {
  const calls: string[] = [];
  // Directories and the files in them; a pool's volumes are its directory's files.
  const dirs = new Map<string, Set<string>>([["/pool", new Set(["builder.qcow2"])]]);
  const pools = new Map<string, { path: string; running: boolean; autostart: boolean; uuid: string }>([["default", { path: "/pool", running: true, autostart: true, uuid: "00000000-0000-4000-8000-000000000001" }]]);
  const volumesOf = (name: string) => need(dirs.get(pool(name).path), `directory of pool '${name}'`);
  const domains = new Map<string, Domain>([["builder", { disks: ["/pool/builder.qcow2"], mark: "", running: true }]]);
  const world = { tags: ["app:aaa"], time: 100_000, room, stuck: new Set<string>(), failing: new Set<string>(), copyGate: null as Promise<void> | null };
  const need = <T>(value: T | undefined, what: string) => {
    if (value === undefined) throw new Error(`error: failed to get ${what}`);
    return value;
  };
  const builder = () => need(domains.get("builder"), "domain 'builder'");
  const pool = (name: string) => need(pools.get(name), `pool '${name}'`);
  const after = (args: string[], flag: string) => args[args.indexOf(flag) + 1] ?? "";

  const virsh: Virsh = async (args, xml) => {
    const [command = "", ...rest] = args;
    const last = rest.at(-1) ?? "";
    if (world.failing.has(command)) throw new Error(`virsh ${command} failed: error: internal error`);
    if (!["list", "dumpxml", "domstate", "vol-list", "vol-path", "vol-info", "pool-info", "pool-dumpxml", "pool-refresh", "pool-uuid"].includes(command)) calls.push(args.join(" "));
    switch (command) {
      case "list":
        return `${[...domains.keys()].join("\n")}\n`;
      case "dumpxml": {
        const { disks, mark } = need(domains.get(last), `domain '${last}'`);
        return `<domain><name>${last}</name>${mark}<devices>${disks.map((disk) => `<disk type='file' device='disk'><source file='${disk}'/></disk>`).join("")}</devices></domain>`;
      }
      case "domstate":
        return builder().running ? "running\n" : "shut off\n";
      case "shutdown":
        builder().running = false;
        return "";
      case "start":
        builder().running = true;
        return "";
      case "destroy":
        need(domains.get(last), `domain '${last}'`);
        if (world.stuck.has(last)) throw new Error(`virsh destroy failed: ${last} is stuck`);
        domains.delete(last);
        return "";
      case "create": {
        const name = need(/<name>([^<]+)<\/name>/.exec(xml ?? "")?.[1], "a name");
        const disks = [...(xml ?? "").matchAll(/<source file='([^']+)'/g)].map(([, file]) => file ?? "");
        domains.set(name, { disks, mark: /<metadata>.*<\/metadata>/.exec(xml ?? "")?.[0] ?? "", running: true });
        return "";
      }
      case "pool-info": {
        const { running, autostart } = pool(last);
        return `Name: ${last}\nState: ${running ? "running" : "inactive"}\nAutostart: ${autostart ? "yes" : "no"}\n`;
      }
      case "pool-dumpxml":
        return `<pool type='dir'><name>${last}</name><target><path>${pool(last).path}</path></target></pool>`;
      case "pool-define": {
        const field = (pattern: RegExp) => need(pattern.exec(xml ?? "")?.[1], "a pool definition");
        pools.set(field(/<name>([^<]+)<\/name>/), { path: field(/<path>([^<]+)<\/path>/), running: false, autostart: false, uuid: field(/<uuid>([^<]+)<\/uuid>/) });
        return "";
      }
      case "pool-uuid":
        return `${pool(last).uuid}\n`;
      case "pool-build":
        if (!dirs.has(pool(last).path)) dirs.set(pool(last).path, new Set());
        return "";
      case "pool-start":
        if (!dirs.has(pool(last).path)) throw new Error(`virsh pool-start failed: cannot open directory '${pool(last).path}': No such file or directory`);
        pool(last).running = true;
        return "";
      case "pool-autostart":
        pool(last).autostart = true;
        return "";
      case "vol-list": {
        const name = after(args, "--pool");
        return [" Name  Path", "-----", ...[...volumesOf(name)].map((volume) => ` ${volume}  ${pool(name).path}/${volume}`), ""].join("\n");
      }
      case "vol-path": {
        const name = after(args, "--pool");
        need(volumesOf(name).has(last) ? true : undefined, `volume '${last}'`);
        return `${pool(name).path}/${last}\n`;
      }
      case "vol-delete": {
        const volumes = volumesOf(after(args, "--pool"));
        need(volumes.has(last) ? true : undefined, `volume '${last}'`);
        volumes.delete(last);
        return "";
      }
      case "vol-create-from": {
        const into = volumesOf(after(args, "--pool"));
        const name = need(/<name>([^<]+)<\/name>/.exec(xml ?? "")?.[1], "a volume name");
        const copies = [...into].filter((volume) => volume.includes("-golden-")).length;
        into.add(name);
        await world.copyGate;
        if (copies >= world.room) throw new Error("virsh vol-create-from failed: error: no space left on device");
        return "";
      }
      case "vol-create-as":
        volumesOf(rest[0] ?? "").add(rest[1] ?? "");
        return "";
      case "vol-info":
        if (args.includes("--pool")) {
          const volume = args[args.indexOf("--pool") + 2] ?? "";
          need(volumesOf(after(args, "--pool")).has(volume) ? true : undefined, `volume '${volume}'`);
        }
        return "Name: x\nCapacity: 42949672960\nAllocation: 21474836480\n";
      default:
        return "";
    }
  };
  // A domain an earlier run, or someone else, left: its disks and the mark it carries, if any.
  const leave = (name: string, disks: string[], mark = "") => void domains.set(name, { disks, mark, running: true });
  // Every volume a call deleted, as `pool/volume`.
  const deleted = () => calls.filter((call) => call.startsWith("vol-delete")).map((call) => `${call.split(" ")[2]}/${call.split(" ").at(-1)}`);
  // The install's own pool, made by an earlier start, holding `volumes` and its marker.
  const ownPool = (volumes: string[] = []) => {
    dirs.set("/runnerbox-box", new Set(["runnerbox-pool-box.marker", ...volumes]));
    pools.set("runnerbox-box", { path: "/runnerbox-box", running: true, autostart: true, uuid: jobPoolUuid("box") });
  };
  const ours = () => dirs.get("/runnerbox-box") ?? new Set<string>();
  return { virsh, calls, pools, dirs, domains, world, builder, leave, deleted, ownPool, ours };
}
