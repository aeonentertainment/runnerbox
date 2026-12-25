import { connect } from "node:net";
import { isSshHost } from "@runnerbox/client-runtime";

// Waits, after macOS refused the app's ssh the local network, for the same machine to answer the
// app itself. macOS judges a connect from main as it judges the ssh main runs: both are the app's
// (TN3179, "macOS considers the app to be the responsible code"). macOS has no way to ask whether
// access is allowed, so the only way to know is a connect, a plain TCP one with nothing sent.

export type ProbeTarget = { readonly host: string; readonly port: number };
// One connect: true when the machine answered, false otherwise. `signal` ends it early.
export type Attempt = (target: ProbeTarget, signal: AbortSignal, timeoutMs: number) => Promise<boolean>;

const OPTIONS = { everyMs: 1_500, forMs: 5 * 60_000, attemptMs: 3_000 };

// Where ssh went for `host` as the page names it: no `user@`, and no brackets round an IPv6
// address. Null for anything that isn't an SSH host, or a port that isn't one.
export function probeTarget(host: string, port: number | null): ProbeTarget | null {
  if (!isSshHost(host) || (port !== null && !(Number.isInteger(port) && port > 0 && port < 65536))) return null;
  const machine = host.slice(host.lastIndexOf("@") + 1).replace(/^\[(.*)\]$/, "$1");
  return machine === "" ? null : { host: machine, port: port ?? 22 };
}

// A refusal answers too: it came back from the machine, so macOS let the connect out. A blocked
// one fails with EHOSTUNREACH, as ssh's "No route to host" did. Node may try each of a name's
// addresses and fail with all of their errors.
export function answered(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const errors = error instanceof AggregateError ? error.errors : [error];
  return errors.some((each) => each instanceof Error && "code" in each && each.code === "ECONNREFUSED");
}

export const attempt: Attempt = (target, signal, timeoutMs) =>
  new Promise((resolve) => {
    const socket = connect({ host: target.host, port: target.port, timeout: timeoutMs });
    const end = (result: boolean) => {
      socket.destroy();
      signal.removeEventListener("abort", aborted);
      resolve(result);
    };
    const aborted = () => end(false);
    signal.addEventListener("abort", aborted);
    socket.once("connect", () => end(true));
    socket.once("timeout", () => end(false));
    socket.once("error", (error) => end(answered(error)));
  });

// Tries `target` until it answers or `forMs` has passed, one connect at a time, `everyMs` apart,
// then calls `onEnd` once with whether it answered. The returned stop ends it with no call.
export function waitUntilReachable(target: ProbeTarget, onEnd: (reached: boolean) => void, { run = attempt, ...options }: Partial<typeof OPTIONS> & { readonly run?: Attempt } = {}): () => void {
  const { everyMs, forMs, attemptMs } = { ...OPTIONS, ...options };
  const deadline = Date.now() + forMs;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    clearTimeout(timer);
    controller.abort();
  };
  const end = (reached: boolean) => {
    stop();
    onEnd(reached);
  };
  const next = async () => {
    if (controller.signal.aborted) return;
    if (Date.now() >= deadline) return end(false);
    const reached = await run(target, controller.signal, attemptMs).catch(() => false);
    if (controller.signal.aborted) return;
    if (reached) return end(true);
    timer = setTimeout(next, everyMs);
  };
  void next();
  return stop;
}
