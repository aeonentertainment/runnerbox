import { useSearch } from "@tanstack/react-router";
import { useStore } from "zustand";
import { pullsEverywhere } from "../lib/pullsEverywhere.ts";
import { parseSearch } from "../lib/search.ts";
import { runtime } from "../runtime.ts";
import { usePullRequestsEverywhere } from "./usePullRequestsEverywhere.ts";
import { useRange } from "./useRange.ts";
import { useAtomValue } from "@effect/atom-react";
import { dailyTotalsEverywhereAtom, reposEverywhereAtom } from "../state/history.ts";
import { runnerQueueEverywhereAtom } from "../state/runnerMachines.ts";
import { setUpEverywhereAtom } from "../state/setUpAnswers.ts";
import { reviewsRead, runnersRead, setUpAcross, setUpFrom, UNKNOWN_AFTER_MS } from "../lib/setUp.ts";
import { useRunnerMachines } from "./useRunnerMachines.ts";
import { useWaitOver } from "./useWaitOver.ts";

// What Overview reads from every connected machine, through the hooks Runners and Pull
// requests use, narrowed to the machine in the URL's `machine` when there is one, as on Runners,
// and to its `repo`. Runners don't say which repository their job is from, so they stay whole.
// Daily totals cover twice the range, so the range can be compared with the period before it. A
// machine that's offline keeps what it last answered.
export function useOverview() {
  const { days } = useRange();
  const { machine: key, repo } = parseSearch(useSearch({ strict: false }));
  const environments = useStore(runtime.store, (state) => state.environments);
  const connections = useStore(runtime.store, (state) => state.connections);
  const totals = useAtomValue(dailyTotalsEverywhereAtom({ days: days * 2, repo: repo ?? null }));
  const repoLists = useAtomValue(reposEverywhereAtom);
  const pulls = usePullRequestsEverywhere();
  const runners = useRunnerMachines(days);
  const queues = useAtomValue(runnerQueueEverywhereAtom);
  const answers = useAtomValue(setUpEverywhereAtom);
  const picked = runners.find((runner) => runner.key === key) ?? null;
  const shows = ({ environmentId }: { readonly environmentId: string }) => picked === null || picked.environmentId === environmentId;
  // Repositories with jobs on any machine, and those with reviews on, whose jobs may all run on GitHub's runners.
  const repos = new Set([...repoLists, ...pulls.machines.flatMap(({ view }) => view.repos.flatMap((each) => (each.review ? [each.repo] : [])))]);
  const machines = environments.filter(shows).map((environment) => {
    const answer = totals.find((each) => each.environment.environmentId === environment.environmentId);
    return {
      environmentId: environment.environmentId,
      label: environment.label,
      online: connections[environment.environmentId]?.status === "connected",
      days: answer?.data,
      // A server older than daily totals refuses them, which isn't the same as nothing having run.
      noTotals: answer?.data === undefined && answer?.isError === true,
      queue: queues.get(environment.environmentId),
    };
  });
  const shownRunners = picked ? [picked] : runners;
  const waitedOut = useWaitOver(UNKNOWN_AFTER_MS, `${key ?? ""} ${repo ?? ""}`);
  const shownAnswers = answers.filter(shows);
  return {
    runners,
    picked,
    machines,
    shownRunners,
    // Whether runners and reviews are set up on the machines shown, for overviewParts: null while one
    // may still answer, for at most UNKNOWN_AFTER_MS.
    setUp: {
      runners: setUpAcross(shownAnswers.map((answer) => setUpFrom(answer.runners, runnersRead, waitedOut))),
      reviews: setUpAcross(shownAnswers.map((answer) => setUpFrom(answer.reviews, reviewsRead, waitedOut))),
    },
    repo: repo ?? null,
    repos: [...repos].toSorted(),
    pulls: pullsEverywhere(pulls.machines.filter(shows)).flatMap(({ pull }) => (repo === undefined || pull.repo === repo ? [pull] : [])),
    pullsLoaded: pulls.machines.length > 0,
  };
}

export type OverviewMachine = ReturnType<typeof useOverview>["machines"][number];
