import { registrarSocketPath } from "./protocol.ts";
import { askServe } from "./serve-socket.ts";

// How many jobs GitHub has queued for each of these labels, as `runnerbox serve` last saw it, or
// null when it can't say, including when it isn't running.
export function serveDemand(stateDir: string, labels: ReadonlyArray<string>) {
  const path = registrarSocketPath(stateDir);
  return async (): Promise<ReadonlyMap<string, number> | null> => {
    const answer = await askServe(path, { op: "demand", labels: [...labels] }).catch(() => null);
    if (answer === null || !("waiting" in answer) || answer.waiting === null) return null;
    return new Map(labels.map((label) => [label, answer.waiting?.[label] ?? 0]));
  };
}
