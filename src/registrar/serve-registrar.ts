import { lstat } from "node:fs/promises";
import { connect } from "node:net";
import { dirname } from "node:path";
import { type } from "arktype";
import { RegistrarAnswer, type RegistrarRequest, registrarSocketPath } from "./protocol.ts";
import type { Registrar } from "./registrar.ts";

const MAX_ANSWER_BYTES = 64 * 1024;
const TIMEOUT_MS = 60_000;

type ServeInstall = { org: string; allowPublicRepos: boolean; stateDir: string };

// A registrar that asks `runnerbox serve`, which calls GitHub with its App sign-in. `up` never
// sees that sign-in, only each job's registration.
export function serveRegistrar({ org, allowPublicRepos, stateDir }: ServeInstall): Registrar {
  const path = registrarSocketPath(stateDir);
  return {
    mint: async (runnerName, label) => {
      const answer = await ask(path, { op: "mint", org, runnerName, label, allowPublicRepos });
      if (!("jitConfig" in answer)) throw new Error("runnerbox serve answered a registration without one");
      return { runnerId: answer.runnerId, jitConfig: answer.jitConfig };
    },
    remove: async (runnerId) => {
      await ask(path, { op: "remove", org, runnerId });
    },
    anyBusy: async (runnerIds) => {
      const answer = await ask(path, { op: "busy", org, runnerIds: [...runnerIds] });
      if (!("busy" in answer)) throw new Error("runnerbox serve didn't say whether runners are busy");
      return answer.busy;
    },
  };
}

async function ask(path: string, request: RegistrarRequest) {
  await ownedByMe(dirname(path));
  await ownedByMe(path);
  const line = await new Promise<string>((resolve, reject) => {
    const socket = connect(path);
    let received = "";
    socket.setEncoding("utf8");
    socket.setTimeout(TIMEOUT_MS, () => socket.destroy(new Error("runnerbox serve didn't answer in time")));
    socket.on("error", (error) => reject(new Error(`Can't reach runnerbox serve to register runners: ${error.message}`)));
    socket.on("data", (chunk: string) => {
      received += chunk;
      if (received.length > MAX_ANSWER_BYTES) socket.destroy(new Error("runnerbox serve's answer is too large"));
    });
    socket.on("end", () => resolve(received));
    socket.end(`${JSON.stringify(request)}\n`);
  });
  const answer = RegistrarAnswer(JSON.parse(line));
  if (answer instanceof type.errors) throw new Error(`runnerbox serve's answer isn't valid: ${answer.summary}`);
  if (!answer.ok) throw new Error(answer.error);
  return answer;
}

// The socket and its directory must be this user's alone, so another user can't answer in serve's place.
async function ownedByMe(path: string) {
  const { uid, mode } = await lstat(path).catch(() => {
    throw new Error(`${path} doesn't exist. Is runnerbox serve running and signed in to GitHub?`);
  });
  if (uid !== process.getuid?.() || (mode & 0o077) !== 0) throw new Error(`${path} isn't this user's alone, so up won't use it.`);
}
