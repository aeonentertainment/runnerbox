import { type ChildProcess, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { type BrowseEvent, foundHosts, readAvahiLine, readDnsSdLine, SERVICE_TYPE } from "./foundHosts.ts";

// Browses for runnerbox machines with the OS's own DNS-SD browser, so no mDNS packet is parsed in
// the app: `dns-sd` on macOS, which asks mDNSResponder, and `avahi-browse` on Linux where it's
// installed. Only names are asked for; no record is resolved and no machine is contacted. Anything
// that fails, a refused Local Network permission or a missing browser among them, finds nothing
// until a later start works.
export type Spawn = (command: string, args: ReadonlyArray<string>) => ChildProcess;
const spawnBrowser: Spawn = (command, args) => spawn(command, args, { stdio: ["ignore", "pipe", "ignore"] });

// `localOnly` sees only registrations made on this machine with `dns-sd -lo -R`, for hand tests
// that mustn't touch a real network.
export function browseCommand(platform: NodeJS.Platform, localOnly: boolean): { readonly command: string; readonly args: ReadonlyArray<string>; readonly read: (line: string) => BrowseEvent | null } | null {
  if (platform === "darwin") return { command: "dns-sd", args: [...(localOnly ? ["-lo"] : []), "-B", SERVICE_TYPE, "local."], read: readDnsSdLine };
  if (platform === "linux" && !localOnly) return { command: "avahi-browse", args: ["--parsable", "--no-db-lookup", SERVICE_TYPE], read: readAvahiLine };
  return null;
}

// Waits before starting a browser that stopped: macOS may refuse access before the person answers
// its prompt, so the first browse can end and a later one find machines. A browse that ran a
// minute starts the waits over.
const RETRY_MS = [2_000, 5_000, 15_000, 30_000];
const LONG_RUN_MS = 60_000;

// Calls `onHosts` with every change to the hosts found, until the returned stop is called. A
// browser that exits, or can't start, is started again after a wait, while not stopped.
export function browse(
  onHosts: (hosts: ReadonlyArray<string>) => void,
  options: { readonly platform: NodeJS.Platform; readonly localOnly: boolean; readonly run?: Spawn; readonly retryMs?: ReadonlyArray<number> },
): () => void {
  const chosen = browseCommand(options.platform, options.localOnly);
  if (chosen === null) return () => {};
  const command = chosen;
  const waits = options.retryMs ?? RETRY_MS;
  let stopped = false;
  let child: ChildProcess | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let tries = 0;

  const again = () => {
    if (stopped) return;
    timer = setTimeout(start, waits[Math.min(tries, waits.length - 1)]);
    tries++;
  };
  function start() {
    if (stopped) return;
    const found = foundHosts();
    const began = Date.now();
    let running: ChildProcess;
    try {
      running = (options.run ?? spawnBrowser)(command.command, command.args);
    } catch {
      return again();
    }
    child = running;
    let ended = false;
    // A spawn that fails says so with `error`, and may or may not `close` too.
    const end = () => {
      if (ended) return;
      ended = true;
      child = null;
      if (found.hosts().length > 0 && !stopped) onHosts([]);
      if (Date.now() - began > LONG_RUN_MS) tries = 0;
      again();
    };
    running.once("error", end);
    running.once("close", end);
    if (running.stdout) {
      createInterface({ input: running.stdout }).on("line", (line) => {
        const event = command.read(line);
        if (!stopped && event !== null && found.apply(event)) onHosts(found.hosts());
      });
    }
  }

  start();
  return () => {
    stopped = true;
    clearTimeout(timer);
    child?.kill();
  };
}
