import type { HistorySyncView, RepoSync } from "@runnerbox/contracts";
import { formatAge } from "./format.ts";

const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const day = (iso: string) => new Date(iso).toLocaleDateString([], { month: "short", day: "numeric" });

// The one thing worth saying about reading `repo` from GitHub, or any repository without one: that
// it's being read now, why the last read stopped, how far back and how lately it was read in full,
// that the server has nothing to read with, or nothing.
export function readingLine(view: HistorySyncView, repo: string | undefined, now: number) {
  const repos = repo === undefined ? view.repos : view.repos.filter((each) => each.repo === repo);
  const name = (each: RepoSync) => (repo === undefined ? `${each.repo} ` : "");
  const reading = repos.find((each) => each.reading);
  if (reading) return `Reading ${name(reading)}from GitHub${reading.added ? `, ${reading.added} jobs so far` : ""}.`;
  if (view.pausedUntil) return `Reading from GitHub waits until ${time(view.pausedUntil)}, to leave requests for other tools.`;
  const stopped = repos.find((each) => each.problem);
  if (stopped) return `Couldn't read ${name(stopped)}from GitHub: ${stopped.problem}`;
  const last = repos.filter((each) => each.readAt !== null).toSorted((a, b) => (a.readAt ?? "").localeCompare(b.readAt ?? "")).at(-1);
  const noToken = view.canRead ? "" : " No GitHub token to read it again.";
  if (last?.readAt) return `Read from GitHub ${formatAge(last.readAt, now)} ago${!last.complete && last.readBackTo ? `, back to ${day(last.readBackTo)} only` : ""}.${noToken}`;
  return view.canRead || repo === undefined ? null : "No GitHub token to read it with.";
}

// What a page says instead of an all-clear while `repo`, or any repository, is short of a full read:
// being read, stopped by a problem, or never read back as far as the server keeps. Null once every
// one is read in full. Nothing found yet isn't nothing wrong.
export function unreadLine(view: HistorySyncView, repo: string | undefined, now: number) {
  const repos = repo === undefined ? view.repos : view.repos.filter((each) => each.repo === repo);
  if (!repos.some((each) => each.reading || each.problem !== null || !each.complete)) return null;
  return readingLine(view, repo, now) ?? "Job history isn't read from GitHub in full yet.";
}
