import { waitAsked } from "../github/github-refused.ts";
import type { Removal } from "../github/runner-registration.ts";

// A failed removal is tried again no sooner than this, or than GitHub asked.
const RETRY_MS = 15_000;

// What asking for a removal came to. A failure says whether a request was sent this time, or it's
// still waiting out the last one's.
export type Attempt = Removal | { failed: string; retryInMs: number; sent: boolean };

// One registration's removal, shared by everything that wants the runner gone: the slot's watcher,
// the drain and the clean-up after its container exits. It owns the one request in flight and the
// time before which none is sent, so they never double up or ask sooner than GitHub said. Removed
// and gone are final; busy isn't, since a runner that finishes a job can be asked again.
export function createRunnerRemoval(
  runnerId: number,
  { release, monotonic }: { release: (runnerId: number, signal: AbortSignal) => Promise<Removal>; monotonic: () => number },
) {
  let final: "removed" | "gone" | null = null;
  let inFlight: Promise<Attempt> | null = null;
  let controller = new AbortController();
  let notBefore = Number.NEGATIVE_INFINITY;
  const attempt = (): Promise<Attempt> => {
    if (final) return Promise.resolve(final);
    if (inFlight) return inFlight;
    const left = notBefore - monotonic();
    if (left > 0) return Promise.resolve({ failed: "waiting as long as GitHub asked", retryInMs: left, sent: false });
    controller = new AbortController();
    inFlight = release(runnerId, controller.signal)
      .then(
        (removal): Attempt => {
          if (removal !== "busy") final = removal;
          return removal;
        },
        (error: unknown): Attempt => {
          const retryInMs = Math.max(RETRY_MS, waitAsked(error) ?? 0);
          notBefore = monotonic() + retryInMs;
          return { failed: error instanceof Error ? error.message : String(error), retryInMs, sent: true };
        },
      )
      .finally(() => (inFlight = null));
    return inFlight;
  };
  // Ends the request in flight, if any, for everyone waiting on it, as at the drain's deadline.
  const abort = () => controller.abort(new Error("gave up waiting for GitHub"));
  return { runnerId, attempt, abort };
}

export type RunnerRemoval = ReturnType<typeof createRunnerRemoval>;
