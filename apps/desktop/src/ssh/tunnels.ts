import { type ChildProcess, execFile, spawn } from "node:child_process";
import { connect, createServer } from "node:net";
import type { SshRoute } from "@runnerbox/client-runtime";
import { pairArgs, parsePairOutput, SshRouteError, tunnelArgs } from "./command.ts";

const READY_TIMEOUT_MS = 15_000;
const PAIR_TIMEOUT_MS = 30_000;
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

// Starts `ssh` with these arguments; a test passes a stand-in.
export type SpawnSsh = (args: ReadonlyArray<string>) => ChildProcess;
const spawnSsh: SpawnSsh = (args) => spawn(SSH, args, { stdio: ["ignore", "ignore", "pipe"] });

// SSH port forwards owned by the desktop app's main process. The renderer only ever sees the local
// URL a forward gives it; the remote server keeps binding loopback. A forward is listed from the
// moment it's asked for, so a second open joins it and a close stops it even while it's starting.
export function createTunnels(run: SpawnSsh = spawnSsh) {
  const tunnels = new Map<string, Promise<Tunnel>>();

  async function start(route: SshRoute): Promise<Tunnel> {
    const port = await freePort();
    const child = run(tunnelArgs(route, port));
    let stderr = "";
    let gone = false;
    child.stderr?.on("data", (chunk: Buffer) => (stderr = (stderr + chunk.toString()).slice(-2000)));
    const exited = new Promise<never>((_, reject) =>
      child.once("exit", (code) => {
        gone = true;
        reject(new SshRouteError(stderr.trim() || `ssh exited ${code}`));
      }),
    );
    const listening = (async () => {
      const deadline = Date.now() + READY_TIMEOUT_MS;
      while (!gone && Date.now() < deadline) {
        if (await accepts(port)) return;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      if (gone) return;
      child.kill();
      throw new SshRouteError("The SSH forward didn't open in time.");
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
        starting.then((tunnel) => tunnel.child.once("exit", forget), forget);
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
        execFile(SSH, pairArgs(route), { timeout: PAIR_TIMEOUT_MS }, (error, stdout, stderr) => {
          // All of what ssh said, not its last line: an unknown host key and a changed one end alike.
          if (error) return reject(new SshRouteError(stderr.trim().slice(-2000) || error.message));
          try {
            resolve(parsePairOutput(stdout));
          } catch (failure) {
            reject(failure);
          }
        });
      }),
  };
}
