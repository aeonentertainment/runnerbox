import { type ChildProcess, spawn } from "node:child_process";
import { connect, createServer } from "node:net";
import { type SshRoute, sshRefusalMessage } from "@runnerbox/client-runtime";
import { pairArgs, parsePairOutput, SshRouteError, tunnelArgs } from "./command.ts";
import { type SshEnd, sshRefusalReader } from "./refusalReader.ts";
import type { RenamedSearch } from "./renamedSearch.ts";

// How long a forward has to listen, and the pairing command to finish. A try under another name
// (`renamedSearch`) gets less, since it's one of several.
const TIMEOUTS = { readyMs: 15_000, pairMs: 30_000, trialReadyMs: 5_000 };
const SSH = process.platform === "win32" ? "ssh.exe" : "ssh";

// A forward that listens: its ssh, its URL, and the host to save the route under when the machine
// proved the key known for another name.
type Opened = { readonly child: ChildProcess; readonly baseUrl: string; readonly host?: string };
// A forward asked for: `stop` ends it, starting or open. It stops by itself once no window that
// asked for it still waits for it to open.
type Entry = { readonly opened: Promise<Opened>; readonly stop: AbortController; waiting: number; settled: boolean };

const key = (route: SshRoute) => JSON.stringify([route.host, route.sshPort, route.remotePort]);

// A port nothing listens on now. Another program could take it before ssh binds it, in which
// case ssh exits (ExitOnForwardFailure) and the next connection attempt picks another.
const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      probe.close(() => (typeof address === "object" && address ? resolve(address.port) : reject(new Error("no port"))));
    });
  });

const accepts = (port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = connect(port, "127.0.0.1");
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });

// The pairing command prints one JSON line; anything past this is no pairing code.
const MOST_STDOUT = 64 * 1024;

// Starts `ssh` with these arguments, with its stdout piped when `output` says so; a test passes a stand-in.
export type SpawnSsh = (args: ReadonlyArray<string>, output: boolean) => ChildProcess;
const spawnSsh: SpawnSsh = (args, output) => spawn(SSH, args, { stdio: ["ignore", output ? "pipe" : "ignore", "pipe"] });

// Why ssh failed, decided from all of its stderr as it arrives, as the error the page reads.
const refusalOf = (child: ChildProcess) => {
  const reader = sshRefusalReader(process.platform);
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (chunk: string) => reader.push(chunk));
  return (how: SshEnd) => new SshRouteError(sshRefusalMessage(reader.end(how)));
};

// ssh itself is missing or can't be run.
const cantStart = (error: Error) => new SshRouteError(`ssh couldn't start: ${error.message}`);

// Kills `child` when any of `signals` aborts, until the returned function is called.
function killOn(child: ChildProcess, signals: ReadonlyArray<AbortSignal>) {
  const kill = () => child.kill();
  if (signals.some((signal) => signal.aborted)) kill();
  for (const signal of signals) signal.addEventListener("abort", kill, { once: true });
  const release = () => {
    for (const signal of signals) signal.removeEventListener("abort", kill);
  };
  child.once("exit", release);
  return release;
}

const NEVER = new AbortController().signal;

// SSH port forwards owned by the desktop app's main process. The renderer only ever sees the local
// URL a forward gives it; the remote server keeps binding loopback. A forward is listed from the
// moment it's asked for, so a second open joins it and a close stops it even while it's starting.
// ssh that fails as `renamedSearch` allows is tried again under another name, inside the same
// open, so one search serves every open that joins it, and a close stops it.
export function createTunnels(run: SpawnSsh = spawnSsh, timeouts: Partial<typeof TIMEOUTS> = {}, renamed?: RenamedSearch) {
  const { readyMs, pairMs, trialReadyMs } = { ...TIMEOUTS, ...timeouts };
  const tunnels = new Map<string, Entry>();

  // One ssh forward. `life` ends it at any time; `starting` only until it listens.
  async function forward(route: SshRoute, extra: ReadonlyArray<string>, life: AbortSignal, starting: AbortSignal, waitMs: number): Promise<Opened> {
    const port = await freePort();
    const child = run(tunnelArgs(route, port, extra), false);
    killOn(child, [life]);
    const stopStarting = killOn(child, [starting]);
    const refused = refusalOf(child);
    let gone = false;
    child.once("exit", () => (gone = true));
    // Once its output has closed too, so the reason is read from all of it.
    const exited = new Promise<never>((_, reject) => {
      child.on("error", (error) => {
        gone = true;
        reject(cantStart(error));
      });
      child.once("close", () => reject(refused("ssh_failed")));
    });
    const listening = (async () => {
      const deadline = Date.now() + waitMs;
      while (!gone && Date.now() < deadline) {
        if (await accepts(port)) return;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      // Gone before it listened: the reason comes once its output closes.
      if (gone) return exited;
      child.kill();
      // A changed key ssh warned of before stalling is still the reason.
      throw refused("timed_out");
    })();
    await Promise.race([listening, exited]);
    stopStarting();
    return { child, baseUrl: `http://127.0.0.1:${port}` };
  }

  async function openRoute(route: SshRoute, life: AbortSignal): Promise<Opened> {
    try {
      return await forward(route, [], life, life, readyMs);
    } catch (failure) {
      const found = life.aborted ? null : await renamed?.(route, failure, (extra, starting) => forward(route, extra, life, starting, trialReadyMs), life);
      if (!found) throw failure;
      return found.host === undefined ? found.value : { ...found.value, host: found.host };
    }
  }

  function begin(route: SshRoute) {
    const id = key(route);
    const stop = new AbortController();
    const entry: Entry = { opened: openRoute(route, stop.signal), stop, waiting: 0, settled: false };
    tunnels.set(id, entry);
    // A forward opened for a numbered name is the one the route saved under its root's name uses.
    let also: string | null = null;
    const forget = () => {
      for (const each of [id, also]) if (each !== null && tunnels.get(each) === entry) tunnels.delete(each);
    };
    entry.opened.then(
      (opened) => {
        entry.settled = true;
        if (opened.host !== undefined && !tunnels.has(key({ ...route, host: opened.host }))) tunnels.set((also = key({ ...route, host: opened.host })), entry);
        opened.child.once("exit", forget);
        if (opened.child.exitCode !== null || opened.child.signalCode !== null) forget();
      },
      () => {
        entry.settled = true;
        forget();
      },
    );
    return entry;
  }

  // Ends a forward, or its start, and forgets it under every name it's listed by.
  const end = (entry: Entry) => {
    entry.stop.abort();
    for (const [id, each] of tunnels) if (each === entry) tunnels.delete(id);
  };

  // The pairing command once. `signal` stops it while it runs.
  const pairOnce = (route: SshRoute, extra: ReadonlyArray<string>, signal: AbortSignal) =>
    new Promise<{ code: string; environmentId: string }>((resolve, reject) => {
      const child = run(pairArgs(route, extra), true);
      killOn(child, [signal]);
      const refused = refusalOf(child);
      let stdout = "";
      child.stdout?.setEncoding("utf8");
      child.stdout?.on("data", (chunk: string) => (stdout = (stdout + chunk).slice(0, MOST_STDOUT)));
      const timer = setTimeout(() => {
        child.kill();
        reject(refused("timed_out"));
      }, pairMs);
      child.once("error", (error) => {
        clearTimeout(timer);
        reject(cantStart(error));
      });
      child.once("close", (code) => {
        clearTimeout(timer);
        if (code !== 0) return reject(refused(code === null || code === 255 ? "ssh_failed" : { remoteExit: code }));
        try {
          resolve(parsePairOutput(stdout));
        } catch (failure) {
          reject(failure);
        }
      });
    });

  return {
    // Reuses a live forward for the same route, so reconnecting doesn't spawn another ssh. `signal`
    // is the asking window's life: a window that goes stops waiting, and a forward still starting
    // that no window waits for stops.
    async open(route: SshRoute, signal: AbortSignal = NEVER) {
      const entry = tunnels.get(key(route)) ?? begin(route);
      entry.waiting++;
      const leave = () => {
        entry.waiting--;
        if (entry.waiting === 0 && !entry.settled) end(entry);
      };
      if (signal.aborted) leave();
      else signal.addEventListener("abort", leave, { once: true });
      try {
        const opened = await entry.opened;
        return opened.host === undefined ? { baseUrl: opened.baseUrl } : { baseUrl: opened.baseUrl, host: opened.host };
      } finally {
        signal.removeEventListener("abort", leave);
      }
    },
    // Drops the forward's listing under this route, and ends it, or its start, once no route lists
    // it: one opened for a numbered name is listed under its root's name too, where a saved route
    // may use it.
    close(route: SshRoute) {
      const entry = tunnels.get(key(route));
      tunnels.delete(key(route));
      if (entry !== undefined && ![...tunnels.values()].includes(entry)) end(entry);
    },
    closeAll() {
      for (const entry of new Set(tunnels.values())) entry.stop.abort();
      tunnels.clear();
    },
    // `signal`, the asking window's cancel or life, stops the command and any search. Under another
    // name the search only finds which name proves the key, with a forward that runs nothing there,
    // so a slow command is never cut short by a try's time and no try leaves a code behind. The
    // command then runs once under that name with its own time, and its failure is the one told.
    async fetchPairingCode(route: SshRoute, signal: AbortSignal = NEVER) {
      try {
        return await pairOnce(route, [], signal);
      } catch (failure) {
        const found =
          signal.aborted || renamed === undefined
            ? null
            : await renamed(
                route,
                failure,
                async (extra, trialSignal) => {
                  (await forward(route, extra, signal, trialSignal, trialReadyMs)).child.kill();
                  return extra;
                },
                signal,
              );
        if (!found) throw failure;
        return pairOnce(route, found.value, signal);
      }
    },
  };
}
