import { mkdir, unlink } from "node:fs/promises";
import { connect, createServer, type Server } from "node:net";
import { dirname } from "node:path";

// Holds `path`, a socket only one running `up` per state directory can listen on. The kernel lets go of it
// when that `up` exits, however it exits. Throws when another `up` for the install holds it, since
// two would remove each other's containers and job VMs.
export async function holdInstallLock(path: string) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  try {
    return await listen(path);
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "EADDRINUSE")) throw error;
    if (await held(path)) throw new Error(`another runnerbox up is already running for this install, holding ${path}. Stop that one first; two would destroy each other's jobs.`);
    // Left by an `up` that died without closing it, so nothing listens there.
    await unlink(path);
    return listen(path);
  }
}

function listen(path: string) {
  return new Promise<Server>((resolve, reject) => {
    const server = createServer((socket) => socket.end());
    server.once("error", reject);
    server.listen(path, () => {
      // It mustn't keep `up` alive once everything else is done.
      server.unref();
      resolve(server);
    });
  });
}

// Whether something holds the lock. Only a refused connection, or no socket at all, means no `up`
// does; any other error might be a live one, so it counts as held.
function held(path: string) {
  return new Promise<boolean>((resolve) => {
    const socket = connect(path);
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", (error: NodeJS.ErrnoException) => resolve(error.code !== "ECONNREFUSED" && error.code !== "ENOENT"));
  });
}
