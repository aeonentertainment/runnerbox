import { lstat } from "node:fs/promises";
import { connect } from "node:net";
import { dirname } from "node:path";
import { type } from "arktype";
import { GitHubRefused } from "../github/github-refused.ts";
import { RegistrarAnswer, type RegistrarRequest } from "./protocol.ts";

const MAX_ANSWER_BYTES = 64 * 1024;
const TIMEOUT_MS = 60_000;

// Sends one request to `runnerbox serve`'s socket and returns its answer, or throws what it said.
// `signal` ends the wait early, closing the connection.
export async function askServe(path: string, request: RegistrarRequest, signal?: AbortSignal) {
  await ownedByMe(dirname(path));
  await ownedByMe(path);
  const line = await new Promise<string>((resolve, reject) => {
    const socket = connect(path);
    let received = "";
    socket.setEncoding("utf8");
    socket.setTimeout(TIMEOUT_MS, () => socket.destroy(new Error("runnerbox serve didn't answer in time")));
    signal?.addEventListener("abort", () => socket.destroy(signal.reason instanceof Error ? signal.reason : new Error("stopped waiting for runnerbox serve")), { once: true });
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
  if (!answer.ok) throw answer.retryAfterMs === undefined ? new Error(answer.error) : new GitHubRefused(answer.error, answer.retryAfterMs);
  return answer;
}

// The socket and its directory must be this user's alone, so another user can't answer in serve's place.
async function ownedByMe(path: string) {
  const { uid, mode } = await lstat(path).catch(() => {
    throw new Error(`${path} doesn't exist. Is runnerbox serve running and signed in to GitHub?`);
  });
  if (uid !== process.getuid?.() || (mode & 0o077) !== 0) throw new Error(`${path} isn't this user's alone, so up won't use it.`);
}
