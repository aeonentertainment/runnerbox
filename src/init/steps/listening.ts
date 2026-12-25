import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type } from "arktype";
import { SlotStateFile } from "../../launcher/slot-state.ts";
import { INIT_INSTALL } from "../init-paths.ts";
import { readMade } from "../made.ts";
import type { InitContext, InitStep } from "../init-step.ts";
import { SERVICE } from "../service-unit.ts";

const WAIT_MS = 10 * 60_000;
const POLL_MS = 5_000;

// A runner that registered and has stayed waiting this long has started; one that couldn't, such as
// one that exits at once with "Not configured", is gone well within it.
const STAYED_MS = 10_000;

// Whether a running `up`, started since init last started the service, says a runner has been
// registered and waiting for a job for a while, or is running one, in its state.json. It reads only
// that, not libvirt, so a service without the libvirt group still counts.
async function listening({ stateDir, paths, system }: InitContext) {
  const since = (await readMade(paths.made)).service?.startedAt;
  const text = await readFile(join(stateDir, INIT_INSTALL, "state.json"), "utf8").catch(() => null);
  if (since === undefined || text === null) return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return false;
  }
  const state = SlotStateFile(parsed);
  if (state instanceof type.errors || Date.parse(state.startedAt) < Date.parse(since) || !alive(state.pid)) return false;
  return state.kinds.some((kind) => kind.slots.some((slot) => slot.phase === "busy" || (slot.phase === "registered" && system.now() - Date.parse(slot.since) >= STAYED_MS)));
}

// A process that exists, even one this user may not signal, is alive.
function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
}

export const runnerListening: InitStep = {
  id: "listening",
  title: "Wait for a runner to listen for jobs",
  minutes: [1, 3],
  // Not while the service is about to be started again, or it'd count the old run's runner.
  done: async (context, queued) => !queued.has("service") && (await listening(context)),
  prepare: async () => true,
  run: async (context) => {
    for (let waited = 0; waited < WAIT_MS; waited += POLL_MS) {
      if (await listening(context)) return;
      await context.system.sleep(POLL_MS);
    }
    const { stdout } = await context.system.run("journalctl", ["--user", "-u", SERVICE, "-n", "20", "--no-pager"]);
    throw new Error(`No runner was listening after ${WAIT_MS / 60_000} minutes. The service's last lines:\n${stdout.trim()}`);
  },
  print: async () => [`# Check a runner is listening: its slot reads "registered".\nsystemctl --user status ${SERVICE}`],
};
