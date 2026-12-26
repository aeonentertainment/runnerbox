import type { ReviewLimits } from "@runnerbox/contracts";

// Changes to the review limits, a number or the switch, sent one at a time in the order they were
// made. Each is built on the last limits asked for, not on what the server has answered so far, so
// a change made while another is on its way never undoes it. `shown` hears what to show: the limits
// last asked for, then null once the newest save settles, saved or refused, for the server's own.
// A refused save doesn't stop the ones after it.
export function makeLimitsQueue(save: (limits: ReviewLimits) => Promise<void>, shown: (asked: ReviewLimits | null) => void) {
  let asked: ReviewLimits | null = null;
  let tail: Promise<void> = Promise.resolve();
  let newest = 0;
  return (current: ReviewLimits, change: Partial<ReviewLimits>) => {
    const sending: ReviewLimits = { ...(asked ?? current), ...change };
    asked = sending;
    shown(sending);
    const ticket = ++newest;
    tail = tail
      .then(() => save(sending))
      .catch(() => undefined)
      .finally(() => {
        if (newest !== ticket) return;
        asked = null;
        shown(null);
      });
    return tail;
  };
}
