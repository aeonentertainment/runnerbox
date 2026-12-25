import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type } from "arktype";
import { SlotStateFile } from "../../launcher/slot-state.ts";
import { INIT_INSTALL } from "../init-paths.ts";
import type { InitContext, InitStep } from "../init-step.ts";
import { SERVICE } from "../service-unit.ts";

const WAIT_MS = 10 * 60_000;
const POLL_MS = 5_000;

// Whether a runner is registered and waiting for a job, or already running one, by what `up`
// writes to its state.json. It reads only that, not libvirt, so a service without the libvirt
// group still counts.
async function listening({ stateDir }: InitContext) {
  const text = await readFile(join(stateDir, INIT_INSTALL, "state.json"), "utf8").catch(() => null);
  if (text === null) return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return false;
  }
  const state = SlotStateFile(parsed);
  if (state instanceof type.errors) return false;
  return state.kinds.some((kind) => kind.slots.some((slot) => slot.phase === "registered" || slot.phase === "busy"));
}

export const runnerListening: InitStep = {
  id: "listening",
  title: "Wait for a runner to listen for jobs",
  minutes: [1, 3],
  done: listening,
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
