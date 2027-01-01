// Launches the built desktop app once, with a profile of its own, and fails if its page throws or
// renders nothing. Tests run under Node and browser checks on 127.0.0.1, both secure contexts; only
// the app's own runnerbox:// page is not, so only a launch like this catches what breaks there.
//   node scripts/smoke.ts <app binary> [extra Electron flags]
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const [binary, ...flags] = process.argv.slice(2);
if (!binary) throw new Error("Usage: node scripts/smoke.ts <app binary> [flags]");
const PORT = 9333;
const deadline = (seconds: number) => Date.now() + seconds * 1000;

type Target = { readonly url: string; readonly webSocketDebuggerUrl: string };
// The few parts of a DevTools message read here.
type Answer = { readonly result?: { readonly value?: unknown } } | undefined;
type Message = {
  readonly id?: number;
  readonly method?: string;
  readonly params?: { readonly exceptionDetails?: { readonly text: string; readonly exception?: { readonly description?: string } } };
  readonly result?: Answer;
};

// The app's page, once its window has opened it.
async function appPage(until: number): Promise<Target> {
  while (Date.now() < until) {
    const targets: ReadonlyArray<Target> = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((response) => response.json(), () => []);
    const page = targets.find((target) => target.url.startsWith("runnerbox://"));
    if (page) return page;
    await sleep(500);
  }
  throw new Error("The app never opened its page.");
}

// The Chrome DevTools Protocol over the page's socket: commands by id, and every exception the page throws.
async function devtools(url: string) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  const pending = new Map<number, (result: Answer) => void>();
  const thrown: string[] = [];
  socket.onmessage = (event) => {
    const message: Message = JSON.parse(String(event.data));
    const details = message.params?.exceptionDetails;
    if (message.method === "Runtime.exceptionThrown" && details) thrown.push(details.exception?.description ?? details.text);
    if (typeof message.id === "number") pending.get(message.id)?.(message.result);
  };
  let next = 0;
  const send = (method: string, params: object = {}) =>
    new Promise<Answer>((resolve) => {
      const id = ++next;
      pending.set(id, resolve);
      socket.send(JSON.stringify({ id, method, params }));
    });
  return { send, thrown, close: () => socket.close() };
}

// GitHub's Ubuntu runners don't allow the user namespaces Chromium's sandbox needs. This one launch
// loads only the app's own page, with an empty profile and nothing to protect, so it runs without
// it there. Only here: the app itself always runs sandboxed.
const unsandboxed = process.platform === "linux" ? ["--no-sandbox"] : [];

const profile = await mkdtemp(join(tmpdir(), "runnerbox-smoke-"));
const app = spawn(binary, [...flags, ...unsandboxed, `--remote-debugging-port=${PORT}`], {
  env: { ...process.env, RUNNERBOX_DESKTOP_USER_DATA: profile, RUNNERBOX_DISABLE_UPDATES: "1" },
  stdio: "inherit",
});
try {
  const page = await appPage(deadline(60));
  const { send, thrown, close } = await devtools(page.webSocketDebuggerUrl);
  // Listening first, then a fresh load, so an error at import is seen too.
  await send("Runtime.enable");
  await send("Page.reload", { ignoreCache: true });
  let children = 0;
  const until = deadline(30);
  while (Date.now() < until && children === 0 && thrown.length === 0) {
    await sleep(500);
    const answer = await send("Runtime.evaluate", { expression: `document.getElementById("root")?.childElementCount ?? 0`, returnByValue: true });
    children = Number(answer?.result?.value ?? 0);
  }
  // An effect or a lazy chunk can still throw just after the first render, so listen a little longer.
  if (children > 0 && thrown.length === 0) await sleep(2000);
  // The preload's bridge carries plain data and functions only. A code fetch and its cancel, each
  // by number, reach main and come back through it: the fetch for a host main refuses before any
  // ssh runs, the cancel for a fetch that isn't running.
  const bridged = await send("Runtime.evaluate", {
    expression: `(async () => {
      const ssh = window.runnerbox.ssh;
      const fetched = await ssh.fetchPairingCode({ kind: "ssh", host: "-invalid", sshPort: null, remotePort: 4517, serverCommand: "runnerbox" }, 1).then(() => "fetched", (error) => String(error.message));
      await ssh.cancelPairingCode(1);
      return fetched;
    })()`,
    awaitPromise: true,
    returnByValue: true,
  });
  close();
  if (thrown.length > 0) throw new Error(`The page threw: ${thrown.join("\n")}`);
  if (children === 0) throw new Error("The page rendered nothing in 30 seconds.");
  if (bridged?.result?.value !== "Not an SSH host: -invalid") throw new Error(`A code fetch through the bridge answered: ${String(bridged?.result?.value)}`);
  console.log(`The app's page loaded and rendered, at ${page.url}.`);
} finally {
  // The app writes to its profile until it has exited, so the profile goes only after.
  const exited = app.exitCode !== null || app.signalCode !== null ? Promise.resolve() : once(app, "exit");
  app.kill();
  await exited;
  await rm(profile, { recursive: true, force: true, maxRetries: 5 });
}
