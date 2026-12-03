import type { MachineSample } from "@runnerbox/contracts";

// A running job's memory since it started, from the minute samples of its runner's container,
// `<install>-<kind>-slot<n>`. Empty where jobs don't run in containers of their own.
export function jobMemory(samples: ReadonlyArray<MachineSample>, install: string, runner: { kind: string; slot: number }, since: number) {
  const name = `${install}-${runner.kind}-slot${runner.slot}`;
  return samples.flatMap((sample) => {
    const at = Date.parse(sample.time);
    const reading = sample.install === install && at >= since ? sample.containers?.find((each) => each.name === name) : undefined;
    return reading ? [{ offsetMs: at - since, value: reading.memMiB }] : [];
  });
}
