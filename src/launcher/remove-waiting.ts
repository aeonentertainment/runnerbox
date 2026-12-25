import type { RunnerRemoval } from "./runner-removal.ts";

// A drain that can't remove a waiting runner leaves it to take the next job, so `up` waits for that
// job. It keeps asking for two minutes in all, requests included, on the monotonic clock, well
// within the 30 minutes the service unit gives a drain.
const BUDGET_MS = 120_000;

type Clock = { wait: (ms: number) => Promise<void>; monotonic: () => number; log: (line: string) => void };

// Removes runners still waiting for a job when `up` drains, or one minted as it began, each through
// its own removal, so it waits as long as GitHub asked and shares a request already in flight. One
// on a job, or already gone, is left alone.
export async function removeWaiting(removals: ReadonlyArray<RunnerRemoval>, { wait, monotonic, log }: Clock) {
  const deadline = monotonic() + BUDGET_MS;
  // At the deadline, a request still in flight is aborted, so neither the drain nor anyone else
  // waiting on it waits longer.
  const unfinished = new Set(removals);
  void wait(BUDGET_MS).then(() => unfinished.forEach((removal) => removal.abort()));
  await Promise.all(
    removals.map(async (removal) => {
      await removeOne(removal, deadline, { wait, monotonic, log });
      unfinished.delete(removal);
    }),
  );
}

// Asks one runner's removal until it's settled, or a retry would pass the deadline.
async function removeOne({ runnerId, attempt }: RunnerRemoval, deadline: number, { wait, monotonic, log }: Clock) {
  for (;;) {
    const answer = await attempt();
    if (answer === "busy") return log(`runner ${runnerId} is running a job, which finishes first`);
    if (answer === "gone") return log(`runner ${runnerId} was already gone`);
    if (answer === "removed") return log(`removed runner ${runnerId}`);
    if (monotonic() + answer.retryInMs > deadline) return log(`could not remove runner ${runnerId}, so it may take one more job: ${answer.failed}`);
    log(`could not remove runner ${runnerId}, trying again in ${Math.round(answer.retryInMs / 1000)} seconds: ${answer.failed}`);
    await wait(answer.retryInMs);
  }
}
