// The pool's slots at a moment, now by default: `quiet.slots` inside the daily window, in the host's
// local wall time, and `slots` outside it. A window that passes midnight, such as 22:00 to 06:00, wraps.
export function poolSlots(slots: number, quiet?: { from: string; to: string; slots: number }) {
  if (!quiet) return () => slots;
  const minutes = (clock: string) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));
  const from = minutes(quiet.from);
  const to = minutes(quiet.to);
  return (when = Date.now()) => {
    const date = new Date(when);
    const at = date.getHours() * 60 + date.getMinutes();
    const inside = from <= to ? at >= from && at < to : at >= from || at < to;
    return inside ? Math.min(quiet.slots, slots) : slots;
  };
}
