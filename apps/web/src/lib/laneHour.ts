import type { RunnerLane } from "@runnerbox/contracts";

export const HOUR_MS = 3_600_000;
// A span ending this close to the moment the server wrote it is still going.
const STILL_GOING_MS = 5_000;

type Span = RunnerLane["spans"][number];

// Where a moment sits in the hour before `now`, 0 to 1.
export const inHour = (iso: string, now: number) => Math.min(1, Math.max(0, (Date.parse(iso) - (now - HOUR_MS)) / HOUR_MS));

// How a span reads on its lane: a job by how it's going or went, or what its runner did instead.
export function spanLook(span: Span, now: number) {
  if (span.state !== "job") return span.state;
  if (span.run) return span.run.failed ? "failed" : "finished";
  return Date.parse(span.end) >= now - STILL_GOING_MS ? "running" : "finished";
}
export type SpanLook = ReturnType<typeof spanLook>;

// How much of the hour the lanes spent on jobs, 0 to 1.
export function busyShare(lanes: ReadonlyArray<RunnerLane>, now: number) {
  if (lanes.length === 0) return 0;
  const busy = lanes.flatMap((lane) => lane.spans).reduce((sum, span) => sum + (span.state === "job" ? inHour(span.end, now) - inHour(span.start, now) : 0), 0);
  return Math.min(1, busy / lanes.length);
}
