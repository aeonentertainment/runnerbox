import { existsSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Supervisor, type UpdateStep } from "../Supervisor.ts";

// A supervisor with short timings, for tests that run it as its own process and kill it:
//   node harness.ts <runnerbox.js> <step to stop at, or -> serve ...
// It writes `step-<name>` beside the file as it passes each step, and at the named one waits
// forever, so the test can kill it there. At the step in HOLD_AT it waits until the test writes
// `release-<name>`, so the test can change something there first.
const [file = "", pauseAt = "-", ...args] = process.argv.slice(2);
const supervisor = new Supervisor({
  node: process.execPath,
  nodeArgs: [],
  file,
  args,
  env: process.env,
  stopGraceMs: 500,
  handoffMs: 50,
  preflightTimeoutMs: 2_000,
  trialTimeoutMs: Number(process.env.TRIAL_TIMEOUT_MS ?? 3_000),
  // The keys releases must be signed by, as JSON; none unless a test gives them.
  releaseKeys: JSON.parse(process.env.TEST_RELEASE_KEYS ?? "[]"),
  onStep: async (step: UpdateStep) => {
    writeFileSync(join(dirname(file), `step-${step}`), "");
    if (step === pauseAt) await new Promise(() => undefined);
    while (step === process.env.HOLD_AT && !existsSync(join(dirname(file), `release-${step}`))) await new Promise((resolve) => setTimeout(resolve, 20));
  },
});
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => supervisor.stop(signal));
process.exit(await supervisor.run());
