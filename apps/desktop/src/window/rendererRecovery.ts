import type { RenderProcessGoneDetails } from "electron";

// When the page's renderer crashes, runs out of memory or is killed, Electron leaves the window
// blank. These reasons are worth a reload; a clean exit or a failed launch isn't.
const RECOVERABLE: ReadonlySet<RenderProcessGoneDetails["reason"]> = new Set(["crashed", "oom", "killed", "abnormal-exit"]);

export const isRecoverable = (reason: RenderProcessGoneDetails["reason"]) => RECOVERABLE.has(reason);

// How long to wait before each reload. A few reloads a minute go out quickly; past that a crash
// loop waits for the oldest to age out instead of giving up, so the window is never left blank.
// One schedule per window.
export function reloadSchedule({ delayMs = 500, maxAttempts = 3, windowMs = 60_000 } = {}) {
  let attempts: number[] = [];
  return (now: number) => {
    attempts = attempts.filter((at) => now - at < windowMs);
    const oldest = attempts.length >= maxAttempts ? attempts[attempts.length - maxAttempts] : undefined;
    const reloadInMs = oldest === undefined ? delayMs : Math.max(delayMs, oldest + windowMs - now);
    attempts.push(now + reloadInMs);
    return reloadInMs;
  };
}
