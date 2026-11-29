import { type DemandWant, registrarSocketPath } from "./protocol.ts";
import { askServe } from "./serve-socket.ts";

// How many jobs GitHub has queued for each kind, by its label in its org or repository, as
// `runnerbox serve` last saw it. Null when it can't say, including when it isn't running.
export function serveDemand(stateDir: string, kinds: ReadonlyArray<{ name: string; want: DemandWant }>) {
  const path = registrarSocketPath(stateDir);
  return async (): Promise<ReadonlyMap<string, number> | null> => {
    const answer = await askServe(path, { op: "demand", wants: kinds.map((kind) => kind.want) }).catch(() => null);
    if (answer === null || !("waiting" in answer) || answer.waiting === null) return null;
    const { waiting } = answer;
    return new Map(kinds.map((kind, index) => [kind.name, waiting[index] ?? 0]));
  };
}
