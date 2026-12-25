import type { HistorySyncView, InstallExplained, SinceFacts } from "@runnerbox/contracts";

// The mornings Home's line counts from, in this client's time zone: yesterday's day from 9:00 to
// today's 9:00, then each day before it, a week back, newest first, each with how the line names
// it. Each day is two instants, so a day an hour shorter or longer still ends at 9:00.
export function mornings(now: Date) {
  const at = (daysBack: number) => {
    const day = new Date(now);
    day.setHours(9, 0, 0, 0);
    day.setDate(day.getDate() - daysBack);
    return day;
  };
  const clock = at(0).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return [1, 2, 3, 4, 5, 6, 7].map((daysBack) => ({
    from: at(daysBack).toISOString(),
    to: at(daysBack - 1).toISOString(),
    label: `${daysBack === 1 ? "yesterday" : at(daysBack).toLocaleDateString([], { weekday: "long" })} at ${clock}`,
  }));
}

const listed = (items: ReadonlyArray<string>) => (items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);

export type Runners = { readonly name: string; readonly live: boolean; readonly install: InstallExplained | null };

// What's down on one install, from the tiles the Runners page draws, or null when nothing is or it
// can't be told now. Failing to start is down; stopped on purpose, or paused for memory, isn't.
export function downWords({ name, live, install }: Runners) {
  if (!live || install === null || install.stale || install.runners.length === 0) return null;
  const failing = install.runners.filter((tile) => tile.state === "retrying");
  if (failing.length === install.runners.length) return `No job runs on ${name}.`;
  const kinds = [...Map.groupBy(install.runners, (tile) => tile.kind).entries()].filter(([, tiles]) => tiles.every((tile) => tile.state === "retrying")).map(([kind]) => kind);
  if (kinds.length > 0) return `The ${listed(kinds)} runners on ${name} are down.`;
  return failing.length > 0 ? `Some runners on ${name} keep failing.` : null;
}

// One saved machine for the line: whether it's connected, the facts its server gave this
// connection since it connected (null until then), its history sync, and its installs' runners.
export type MachineAnswer = {
  readonly connected: boolean;
  readonly facts: SinceFacts | null;
  readonly sync: HistorySyncView | null;
  readonly runners: ReadonlyArray<Runners>;
};

export type SinceCounts = {
  readonly label: string;
  readonly ran: number;
  readonly passed: number;
  readonly failed: number;
  // Null when any failure's owner isn't known, or two people are signed in on two machines.
  readonly yours: number | null;
  // Counted repositories whose history isn't read in full back over the day.
  readonly unread: ReadonlyArray<string>;
};

// Every machine's answer as one: the counts once every connected machine has answered since it
// connected and some job is known, and what's down. The day is the newest whose window saw a
// counted job anywhere, so a quiet weekend counts from Friday. A repository several machines keep
// is counted once, from the machine that read its history last.
export function combineSince(days: ReturnType<typeof mornings>, answers: ReadonlyArray<MachineAnswer>) {
  const down = answers.flatMap((answer) => answer.runners.flatMap((runners) => downWords(runners) ?? []));
  const connected = answers.filter((answer) => answer.connected);
  const live = connected.flatMap((answer) => (answer.facts ? [{ ...answer, facts: answer.facts }] : []));
  const counts = connected.length > 0 && live.length === connected.length ? countSince(days, live) : null;
  return counts === null && down.length === 0 ? null : { counts, down };
}

function countSince(days: ReturnType<typeof mornings>, live: ReadonlyArray<MachineAnswer & { readonly facts: SinceFacts }>): SinceCounts | null {
  const found = days.findIndex((_, index) => live.some((answer) => answer.facts.repos.some((repo) => repo.windows[index]?.active === true)));
  const index = found < 0 ? 0 : found;
  const day = days[index]!;
  const names = [...new Set(live.flatMap((answer) => answer.facts.repos.map((repo) => repo.repo)))].toSorted();
  const counted = names.map((repo) => {
    const holders = live.flatMap((answer) => {
      const window = answer.facts.repos.find((each) => each.repo === repo)?.windows[index];
      const sync = answer.sync?.repos.find((each) => each.repo === repo);
      return window ? [{ window, sync, readAt: sync?.readAt ? Date.parse(sync.readAt) : Number.NEGATIVE_INFINITY }] : [];
    });
    const { window, sync } = holders.toSorted((a, b) => b.readAt - a.readAt)[0]!;
    const complete = sync !== undefined && !sync.reading && sync.problem === null && sync.readBackTo !== null && Date.parse(sync.readBackTo) <= Date.parse(day.from);
    return { repo, window, complete };
  });
  const ran = counted.reduce((sum, { window }) => sum + window.ran, 0);
  if (ran === 0) return null;
  const failedRepos = counted.filter(({ window }) => window.failed > 0);
  const logins = new Set(live.flatMap((answer) => (answer.facts.signedIn ? [answer.facts.signedIn.toLowerCase()] : [])));
  return {
    label: day.label,
    ran,
    passed: counted.reduce((sum, { window }) => sum + window.passed, 0),
    failed: counted.reduce((sum, { window }) => sum + window.failed, 0),
    yours: logins.size <= 1 && failedRepos.every(({ window }) => window.yours !== null) ? failedRepos.reduce((sum, { window }) => sum + (window.yours ?? 0), 0) : null,
    unread: counted.filter((each) => !each.complete).map((each) => each.repo),
  };
}

const plural = (count: number, one: string, many = `${one}s`) => `${count.toLocaleString()} ${count === 1 ? one : many}`;

export type SinceSay = { readonly tone: "bad" | "good" | "quiet"; readonly text: string };

// Home's one line: what happened since the morning, in counts, then what's down. It never says
// all is well; the list under it shows what needs the owner. "All passed" only when every job
// passed and every counted history is read in full.
export function sinceWords({ counts, down }: NonNullable<ReturnType<typeof combineSince>>): SinceSay {
  const said = counts === null ? [] : countWords(counts);
  const allPassed = counts !== null && counts.failed === 0 && counts.passed === counts.ran && counts.unread.length === 0;
  return {
    tone: down.length > 0 || (counts?.yours ?? 0) > 0 ? "bad" : allPassed ? "good" : "quiet",
    text: [...said, ...down].join(" "),
  };
}

function countWords({ label, ran, passed, failed, yours, unread }: SinceCounts) {
  const whose = failed > 0 && yours !== null && yours > 0 ? `, ${yours} of them on your ${yours === 1 ? "pull request" : "pull requests"}` : "";
  // A cancelled job ran and neither passed nor failed, so "passed" is said only of all of them.
  const outcome = failed > 0 ? ` and ${failed.toLocaleString()} failed` : passed === ran && unread.length === 0 ? (ran === 1 ? " and passed" : " and all passed") : "";
  return [`Since ${label}, ${plural(ran, "job")} ran${outcome}${whose}.`, ...(unread.length > 0 ? [`History of ${listed(unread)} isn't read in full.`] : [])];
}
