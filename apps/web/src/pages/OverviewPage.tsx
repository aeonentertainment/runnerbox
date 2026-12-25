import { Waiting } from "../components/Waiting.tsx";
import { useNavigate } from "@tanstack/react-router";
import { LiveJobDialog } from "../components/job/LiveJobDialog.tsx";
import { JobsEachDay } from "../components/overview/JobsEachDay.tsx";
import { OverviewTotals } from "../components/overview/OverviewTotals.tsx";
import { PullsNow } from "../components/overview/PullsNow.tsx";
import { RANGE_WORDS } from "../components/rangeWords.ts";
import { ReviewOffLine } from "../components/overview/ReviewOffLine.tsx";
import { ReviewsEachDay } from "../components/overview/ReviewsEachDay.tsx";
import { RepoFilter } from "../components/overview/RepoFilter.tsx";
import { ReviewTime } from "../components/overview/ReviewTime.tsx";
import { RunnersNow } from "../components/overview/RunnersNow.tsx";
import { WaitEachDay } from "../components/overview/WaitEachDay.tsx";
import { PageBar } from "../components/PageBar.tsx";
import { PageBody } from "../components/PageBody.tsx";
import { RangeMenu } from "../components/RangeMenu.tsx";
import { MachineFilter } from "../components/runners/MachineFilter.tsx";
import { useOverview } from "../hooks/useOverview.ts";
import { useHistoryReading } from "../hooks/useHistoryReading.ts";
import { useRange } from "../hooks/useRange.ts";
import { useOnlyUp } from "../hooks/useOnlyUp.ts";
import { addMachines, addTotals, comparedPeriods, rangeDays } from "../lib/addTotals.ts";
import { overviewParts } from "../lib/overviewParts.ts";
import type { RootSearch } from "../lib/search.ts";

// The range at a glance, across every connected machine: its totals, then what's happening now and
// day by day. A machine that's offline, or too old to report daily totals, is named at the top and
// never blanks the page. What has never had anything here is left out (overviewParts), once every
// machine has said what's set up or a few seconds have passed. A part left out comes in as soon as
// there's something for it, and a part shown stays (onlyUp).
export function OverviewPage() {
  const navigate = useNavigate();
  const { range, days: length } = useRange();
  const { runners, picked, machines, shownRunners, repo, repos, pulls, pullsLoaded, setUp } = useOverview();
  // Totals from a read that isn't done, such as "Passed 100%" on half the history, say so above them.
  const { unfinished } = useHistoryReading(repo ?? undefined);
  const words = RANGE_WORDS[range];
  const all = addMachines(machines.map((machine) => machine.days));
  const current = rangeDays(all, length);
  const byMachine = machines.flatMap((machine) => (machine.days ? [{ environmentId: machine.environmentId, label: machine.label, days: rangeDays(machine.days, length) }] : []));
  // The usual level is the typical time over the whole window: the range and the period before it.
  const usual = addTotals(all);
  const offline = machines.filter((machine) => !machine.online).map((machine) => machine.label);
  const old = machines.filter((machine) => machine.online && machine.noTotals).map((machine) => machine.label);
  const bar = (
    <PageBar title="Overview">
      {runners.length > 1 ? <MachineFilter machines={runners} picked={picked?.key ?? null} onPick={(machine) => void navigate({ to: ".", search: (previous: RootSearch) => ({ ...previous, machine: machine?.key }) })} /> : null}
      {repos.length > 1 || repo ? <RepoFilter repos={repos} picked={repo} onPick={(picked) => void navigate({ to: ".", search: (previous: RootSearch) => ({ ...previous, repo: picked ?? undefined }) })} /> : null}
      <RangeMenu />
    </PageBar>
  );
  const answered = machines.some((machine) => machine.days || machine.noTotals);
  const { runners: runnersSetUp, reviews: reviewsSetUp } = setUp;
  const live = answered && runnersSetUp !== null && reviewsSetUp !== null ? overviewParts(all, { runners: runnersSetUp, reviews: reviewsSetUp }) : null;
  const key = `${picked?.key ?? ""} ${repo ?? ""} ${range}`;
  const ownMachines = useOnlyUp(live?.ownMachines ?? null, key);
  const reviewParts = useOnlyUp(live?.reviews ?? null, key);
  if (ownMachines === null || reviewParts === null) {
    return (
      <>
        {bar}
        <Waiting />
      </>
    );
  }
  const parts = { ownMachines, reviews: reviewParts };
  // With no daily totals from any machine, only what's happening now is known.
  const totals = machines.some((machine) => machine.days);
  return (
    <>
      {bar}
      <PageBody width="expanded" className="@container gap-10">
        {offline.length > 0 || old.length > 0 ? (
          <div className="flex flex-col text-muted-foreground text-xs">
            {offline.length > 0 ? <span>{offline.join(", ")} offline</span> : null}
            {old.length > 0 ? <span>{old.join(", ")}: too old for daily totals. Update from Settings, under About.</span> : null}
          </div>
        ) : null}
        {unfinished ? <p className="-mb-6 text-muted-foreground">{unfinished}</p> : null}
        <ReviewOffLine />
        {totals ? <OverviewTotals current={addTotals(current)} compared={comparedPeriods(all, length)} before={words.before} parts={parts} /> : null}
        {parts.ownMachines ? <RunnersNow runners={shownRunners} machines={machines} /> : null}
        {parts.reviews ? <PullsNow pulls={pulls} loaded={pullsLoaded} /> : null}
        {totals ? (
          <div className="grid gap-x-12 gap-y-11 @3xl:grid-cols-2">
            <JobsEachDay days={current} byMachine={byMachine} range={words.now} />
            {parts.reviews ? <ReviewsEachDay days={current} pulls={pulls} range={words.now} /> : null}
            <WaitEachDay days={current} usual={usual.typicalWaitMs} byMachine={byMachine} range={words.now} />
            {parts.reviews ? <ReviewTime days={current} usual={usual.typicalReviewMs} range={words.now} /> : null}
          </div>
        ) : null}
      </PageBody>
      <LiveJobDialog />
    </>
  );
}
