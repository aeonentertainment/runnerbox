import { type ChildProcess, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { type BrowseEvent, foundHosts, readAvahiLine, readDnsSdLine, SERVICE_TYPE } from "./foundHosts.ts";

// Browses for runnerbox machines with the OS's own DNS-SD browser, so no mDNS packet is parsed in
// the app: `dns-sd` on macOS, which asks mDNSResponder, and `avahi-browse` on Linux where it's
// installed. Only names are asked for; no record is resolved and no machine is contacted. Anything
// that fails, a refused Local Network permission or a missing browser among them, finds nothing.
export type Spawn = (command: string, args: ReadonlyArray<string>) => ChildProcess;
const spawnBrowser: Spawn = (command, args) => spawn(command, args, { stdio: ["ignore", "pipe", "ignore"] });

// `localOnly` sees only registrations made on this machine with `dns-sd -lo -R`, for hand tests
// that mustn't touch a real network.
export function browseCommand(platform: NodeJS.Platform, localOnly: boolean): { readonly command: string; readonly args: ReadonlyArray<string>; readonly read: (line: string) => BrowseEvent | null } | null {
  if (platform === "darwin") return { command: "dns-sd", args: [...(localOnly ? ["-lo"] : []), "-B", SERVICE_TYPE, "local."], read: readDnsSdLine };
  if (platform === "linux" && !localOnly) return { command: "avahi-browse", args: ["--parsable", "--no-db-lookup", SERVICE_TYPE], read: readAvahiLine };
  return null;
}

// Calls `onHosts` with every change to the hosts found, until the returned stop is called.
export function browse(onHosts: (hosts: ReadonlyArray<string>) => void, options: { readonly platform: NodeJS.Platform; readonly localOnly: boolean; readonly run?: Spawn }): () => void {
  const command = browseCommand(options.platform, options.localOnly);
  if (command === null) return () => {};
  let child: ChildProcess;
  try {
    child = (options.run ?? spawnBrowser)(command.command, command.args);
  } catch {
    return () => {};
  }
  child.on("error", () => undefined);
  const found = foundHosts();
  if (child.stdout) {
    const lines = createInterface({ input: child.stdout });
    lines.on("line", (line) => {
      const event = command.read(line);
      if (event !== null && found.apply(event)) onHosts(found.hosts());
    });
  }
  return () => void child.kill();
}
