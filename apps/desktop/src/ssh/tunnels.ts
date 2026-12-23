import { type ChildProcess, spawn } from "node:child_process";
import { connect, createServer } from "node:net";
import { type SshRoute, sshRefusalMessage } from "@runnerbox/client-runtime";
import { pairArgs, parsePairOutput, SshRouteError, tunnelArgs } from "./command.ts";
import { type SshEnd, sshRefusalReader } from "./refusalReader.ts";

// How long a forward has to listen, and the pairing command to finish.
const TIMEOUTS = { readyMs: 15_000, pairMs: 30_000 };
const SSH = process.platform === "win32" ? "ssh.exe" : "ssh";

type Tunnel = { child: ChildProcess; baseUrl: string; ready: Promise<void> };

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

// SSH port forwards owned by the desktop app's main process. The renderer only ever sees the local
// URL a forward gives it; the remote server keeps binding loopback. A forward is listed from the
// moment it's asked for, so a second open joins it and a close stops it even while it's starting.
export function createTunnels(run: SpawnSsh = spawnSsh, { readyMs, pairMs } = TIMEOUTS) {
  const tunnels = new Map<string, Promise<Tunnel>>();

  async function start(route: SshRoute): Promise<Tunnel> {
    const port = await freePort();
    const child = run(tunnelArgs(route, port), false);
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
      const deadline = Date.now() + readyMs;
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
    return { child, baseUrl: `http://127.0.0.1:${port}`, ready: Promise.race([listening, exited]) };
  }

  // Stops a forward once it has started, or at once if it already has.
  const stop = (entry: Promise<Tunnel> | undefined) => void entry?.then((tunnel) => tunnel.child.kill(), () => undefined);

  return {
    // Reuses a live forward for the same route, so reconnecting doesn't spawn another ssh.
    async open(route: SshRoute) {
      const id = key(route);
      let entry = tunnels.get(id);
      if (entry === undefined) {
        const starting = start(route);
        entry = starting;
        tunnels.set(id, starting);
        const forget = () => {
          if (tunnels.get(id) === starting) tunnels.delete(id);
        };
        // An ssh that never started has no exit, only a forward that never became ready.
        starting.then((tunnel) => {
          tunnel.child.once("exit", forget);
          tunnel.ready.catch(forget);
        }, forget);
      }
      const tunnel = await entry;
      await tunnel.ready;
      return { baseUrl: tunnel.baseUrl };
    },
    close(route: SshRoute) {
      stop(tunnels.get(key(route)));
      tunnels.delete(key(route));
    },
    closeAll() {
      for (const entry of tunnels.values()) stop(entry);
      tunnels.clear();
    },
    fetchPairingCode: (route: SshRoute) =>
      new Promise<{ code: string; environmentId: string }>((resolve, reject) => {
        const child = run(pairArgs(route), true);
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
      }),
  };
}
