import { Waiting } from "../components/Waiting.tsx";
import { useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import type { RootSearch } from "../lib/search.ts";
import { NoHistory } from "../components/NoHistory.tsx";
import { FlakyJobs } from "../components/speed/FlakyJobs.tsx";
import { YourCi } from "../components/speed/YourCi.tsx";
import { useHistoryReading } from "../hooks/useHistoryReading.ts";
import { useWaitOver } from "../hooks/useWaitOver.ts";
import { speedLayout } from "../lib/speedLayout.ts";
import { PageBar } from "../components/PageBar.tsx";
import { PageBody } from "../components/PageBody.tsx";
import { RangeMenu } from "../components/RangeMenu.tsx";
import { RepoPicker } from "../components/RepoPicker.tsx";
import { AllNumbers } from "../components/speed/AllNumbers.tsx";
import { Costs } from "../components/speed/Costs.tsx";
import { Facts } from "../components/speed/Facts.tsx";
import { HealthRows } from "../components/speed/HealthRows.tsx";
import { JobPanel } from "../components/speed/JobPanel.tsx";
import { ALL_MACHINES, MachinePicker } from "../components/speed/MachinePicker.tsx";
import { Savings } from "../components/speed/Savings.tsx";
import { FactsGhost, HealthGhost, SavingsGhost, TimeGhost, WaitGhost } from "../components/speed/SpeedGhosts.tsx";
import { Section } from "../components/speed/Section.tsx";
import { TimeByJob, trendKey } from "../components/speed/TimeByJob.tsx";
import { WaitGrid } from "../components/speed/WaitGrid.tsx";
import { waitGrid, waitSentence } from "../components/speed/waitsByHour.ts";
import { hours, rangeWords } from "../components/speed/words.ts";
import { useActiveEnvironment } from "../hooks/useEnvironment.ts";
import { useInbox } from "../hooks/useInbox.ts";
import { useKept } from "../hooks/useKept.ts";
import { useRange } from "../hooks/useRange.ts";
import { useRepo } from "../hooks/useRepo.ts";
import { useRuns } from "../hooks/useRuns.ts";
import { useServerCapabilityState } from "../hooks/useServerCapabilities.ts";
import { addTotals, rangeDays } from "../lib/addTotals.ts";
import { answerOf } from "../lib/answer.ts";
import { dailyTotalsEverywhereAtom } from "../state/history.ts";
import { ciSummaryEverywhereAtom, healthEverywhereAtom, jobTrendsAtom, kindUsageEverywhereAtom, overviewAtom } from "../state/speed.ts";

// Health always looks back a month, whatever the range: a laptop's week of nights and weekends
// only reads as a pattern over several.
const HEALTH_DAYS = 30;

// Speed and cost leads with what the owner's machines saved, then the totals, each machine's
// health, where the time goes and when jobs wait. The tables fold away at the bottom.
// What each machine measures itself (its runners' time, cost and health) is read from every machine
// picked and added up. Job history is the same on every machine that syncs a repository, so it's
// read from the active one alone, which picking a machine changes. A server too old for any of
// this gets the tables alone.
// How long the page waits for a slow machine's summary before deciding its layout without it.
const SUMMARY_WAIT_MS = 8_000;

export function SpeedPage() {
  const { days } = useRange();
  const { repo, loaded, failed } = useRepo();
  const { capabilities, known } = useServerCapabilityState();
  const { environment, connection } = useActiveEnvironment();
  const [machine, setMachine] = useState(ALL_MACHINES);
  const [picked, setPicked] = useState<string | null>(null);
  const environmentId = environment?.environmentId ?? "";
  const usage = useAtomValue(kindUsageEverywhereAtom(days));
  const summaries = useAtomValue(ciSummaryEverywhereAtom({ repo, days }));
  const summaryWaitOver = useWaitOver(SUMMARY_WAIT_MS, `${environmentId} ${repo} ${days}`);
  const health = useAtomValue(healthEverywhereAtom(HEALTH_DAYS));
  // Each machine runs its own reviews on its own Claude account, so their cost adds up across machines.
  const totals = useAtomValue(dailyTotalsEverywhereAtom({ days, repo: null }));
  const repoTotals = useAtomValue(dailyTotalsEverywhereAtom({ days, repo: repo ?? null }));
  // Carries its repo, so a range change keeps it on screen while the next loads but another repo's
  // jobs never show under this repo's name.
  const trendsQuery = useKept(answerOf(useAtomValue(jobTrendsAtom({ environmentId, repo, days }))), environmentId);
  // The same runs atom Runs reads.
  const runs = useRuns(repo, days);
  const reading = useHistoryReading(repo);
  const overview = useKept(answerOf(useAtomValue(overviewAtom({ environmentId, days }))), environmentId);
  const inbox = useInbox();
  const bar = (
    <PageBar title="Speed and cost" width="wide">
      <MachinePicker value={machine === ALL_MACHINES ? ALL_MACHINES : (environment?.environmentId ?? ALL_MACHINES)} onChange={setMachine} />
      <RepoPicker />
      <RangeMenu />
    </PageBar>
  );
  if (failed && !repo) {
    return (
      <>
        {bar}
        <Waiting failed />
      </>
    );
  }
  if (loaded && !repo) {
    return (
      <>
        {bar}
        <PageBody width="wide">
          <NoHistory />
        </PageBody>
      </>
    );
  }
  // Only a server that has said it's older gets the tables alone; before it answers, the page holds
  // the shape a current server fills. Offline offers nothing to do, which isn't the server being
  // older, so what was loaded stays.
  if (known && connection?.status === "connected" && !capabilities.speed) {
    return (
      <>
        {bar}
        <PageBody width="wide">{repo ? <AllNumbers repo={repo} days={days} /> : null}</PageBody>
      </>
    );
  }
  // One machine picked follows the active one, so the sidebar's switcher moves it too.
  const shown = (environmentId: string) => machine === ALL_MACHINES || environmentId === environment?.environmentId;
  const answered = usage.flatMap((answer) => (answer.data && shown(answer.environment.environmentId) ? [{ environmentId: answer.environment.environmentId, label: answer.environment.label, report: answer.data }] : []));
  const reports = answered.map((answer) => answer.report);
  const kinds = reports.flatMap((report) => report.kinds);
  const priced = reports.flatMap((report) => (report.totalCost ? [report.totalCost.usd] : []));
  const trends = trendsQuery.data !== undefined && trendsQuery.data.repo === repo ? trendsQuery.data.trends : undefined;
  const settled = (query: { data: unknown; isError: boolean }) => query.data !== undefined || query.isError;
  const active = usage.find((answer) => answer.environment.environmentId === environment?.environmentId);
  // The active machine's answers come once, then the page updates in place; other machines fill in
  // as they answer, and one that's offline never holds the page back.
  // Every machine's summary has answered, or failed, or its server is too old for one, so the
  // layout is decided once and can't flip as they come in.
  const layout = speedLayout(
    summaries.filter((answer) => shown(answer.environment.environmentId)).map((answer) => ({ environmentId: answer.environment.environmentId, canAnswer: answer.canAnswer, data: answer.data, isError: answer.isError })),
    environmentId,
    summaryWaitOver,
  );
  const ready = (active === undefined || settled(active)) && (trends !== undefined || trendsQuery.isError) && settled(runs) && settled(overview) && settled(inbox) && layout.decided;
  const reloading = trendsQuery.isPlaceholderData || overview.isPlaceholderData;
  const pickedTrend = trends?.find((trend) => trendKey(trend) === picked) ?? trends?.[0];
  const grid = waitGrid(runs.data ?? []);
  // Two machines serving the same label can name the same bottleneck, so each sentence shows once.
  const sentences = new Set([waitSentence(grid), ...kinds.flatMap((kind) => (kind.bottleneck ? [kind.bottleneck.text] : []))].filter((sentence) => sentence !== null));
  const summary = inbox.data?.summary;
  const spend = (answers: typeof totals) => {
    const reviewDays = answers.flatMap((answer) => (answer.data && shown(answer.environment.environmentId) ? answer.data : []));
    return { reviews: reviewDays.reduce((total, day) => total + day.reviews, 0), usd: reviewDays.reduce((total, day) => total + day.reviewCostUsd, 0) };
  };
  // The same daily totals and range Overview reads, for the picked repository. Job history is the
  // same on every machine that syncs it, so like the rest of the page they're the active machine's
  // own answer, never another machine's. A server too old for daily totals has only the inbox's
  // summary, over every repository.
  const activeDays = repoTotals.find((answer) => answer.environment.environmentId === environmentId)?.data;
  const facts = activeDays ? addTotals(rangeDays(activeDays, days)) : summary;
  const allSpend = spend(totals);
  const repoSpend = spend(repoTotals);
  const reviews = allSpend.reviews > 0 || allSpend.usd > 0 ? { ...allSpend, repo: repo && repoTotals.some((answer) => answer.data) && repoSpend.usd !== allSpend.usd ? { name: repo, ...repoSpend } : null } : null;
  // The repository the answers are for, once they're all in; until then, the page holds its shape.
  const shownRepo = ready ? repo : undefined;
  // The active machine's summary of the repository, by `runnerbox report`'s rules, which the page's
  // numbers come from. Job history is the same on every machine that syncs it.
  const ci = summaries.find((answer) => answer.environment.environmentId === environmentId)?.data;
  // The machine layout or the one that leads with their CI (lib/speedLayout.ts).
  const { own } = layout;
  const rangeStart = Date.now() - days * 86_400_000;
  const readBackTo = ci?.readBackTo && Date.parse(ci.readBackTo) > rangeStart + 3_600_000 ? ci.readBackTo : null;
  return (
    <>
      {bar}
      <PageBody width="wide">
        {/* While the repository is read, or what's stored doesn't reach back the range, the numbers are so far, and the page says so. */}
        {reading.reading && reading.line !== null ? <p className="-mb-6 text-muted-foreground">{reading.line}</p> : readBackTo ? <p className="-mb-6 text-muted-foreground">History here reaches back to {new Date(readBackTo).toLocaleDateString([], { month: "short", day: "numeric" })}, so these numbers start there.</p> : null}
        {/* The sections draw at once and their insides fill in together, so the page keeps its
            shape as answers arrive. While a new range loads, the last answer stays and dims after
            150 ms, so a fast reload never shows. */}
        <div className={`flex flex-col gap-10 transition-opacity ${reloading ? "opacity-40 delay-150" : ""}`}>
          <div className="flex flex-col gap-7">
            {!shownRepo ? (
              <SavingsGhost />
            ) : own ? (
              <Savings usd={priced.length > 0 ? priced.reduce((total, usd) => total + usd, 0) : null} pricesReadOn={reports[0]?.pricesReadOn ?? null} days={days} reviewUsd={reviews?.usd ?? null} />
            ) : (
              ci ? <YourCi summary={ci} days={days} /> : <SavingsGhost />
            )}
            {!shownRepo ? (
              <FactsGhost />
            ) : ci ? (
              <Facts own={own} jobs={ci.jobs} failed={ci.failed} ownMs={ci.runnerboxMs} githubMs={ci.githubMs} otherMs={ci.totalMs - ci.githubMs - ci.runnerboxMs} typicalJobMs={ci.typicalJobMs} typicalWaitMs={ci.typicalWaitMs} />
            ) : (
              <Facts own={own} jobs={facts?.jobs ?? null} failed={null} ownMs={facts?.ownMachinesMs ?? null} githubMs={facts?.githubMachinesMs ?? null} otherMs={facts !== undefined && "otherRunnersMs" in facts ? (facts.otherRunnersMs ?? 0) : 0} typicalJobMs={overview.data?.p50Ms ?? null} typicalWaitMs={facts?.typicalWaitMs ?? null} />
            )}
          </div>
          {own ? (
            <Section title="Health, machine by machine" note={`last ${HEALTH_DAYS} days`}>
              {shownRepo ? (
                <HealthRows
                  length={HEALTH_DAYS}
                  machines={health.flatMap((answer) =>
                    shown(answer.environment.environmentId) ? [{ environmentId: answer.environment.environmentId, label: answer.environment.label, health: answer.data, isError: answer.isError }] : [],
                  )}
                />
              ) : (
                <HealthGhost />
              )}
            </Section>
          ) : null}
          <Section title="Where the time goes" note={shownRepo && trends && trends.length > 0 ? `${hours(trends.reduce((total, trend) => total + trend.runnerMs, 0))} across ${trends.length} kind${trends.length === 1 ? "" : "s"} of job` : undefined}>
            {shownRepo ? (
              <div className="grid gap-x-10 gap-y-6 min-[900px]:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
                <TimeByJob trends={trends ?? []} picked={pickedTrend ? trendKey(pickedTrend) : null} onPick={setPicked} />
                {pickedTrend ? <JobPanel trend={pickedTrend} runs={runs.data} repo={shownRepo} days={days} /> : null}
              </div>
            ) : (
              <TimeGhost />
            )}
          </Section>
          {shownRepo && !own && ci ? (
            <Section title="What looks flaky" note="failed, then passed on a retry">
              <FlakyJobs jobs={ci?.passedOnRetry ?? []} />
            </Section>
          ) : null}
          <Section title="When jobs wait for a runner" note="typical wait, by weekday and hour">
            {!shownRepo ? (
              <WaitGhost />
            ) : runs.data && runs.data.length > 0 ? (
              <div className="grid items-start gap-x-10 gap-y-4 min-[900px]:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
                <WaitGrid grid={grid} />
                <div className="flex flex-col gap-2 text-foreground/90">
                  {[...sentences].map((sentence) => (
                    <p key={sentence}>{sentence}</p>
                  ))}
                </div>
              </div>
            ) : (
              <p className="text-muted-foreground">{runs.isError ? "Couldn't read the job history." : "No jobs ran in this repository in this time."}</p>
            )}
          </Section>
          {shownRepo && reports[0] && (priced.length > 0 || reviews) ? (
            <Section title="What it costs" note={rangeWords(days)}>
              <Costs machines={answered.map(({ report, ...machine }) => ({ ...machine, kinds: report.kinds }))} pricesReadOn={reports[0].pricesReadOn} reviews={reviews} />
            </Section>
          ) : null}
          {shownRepo && !own ? (
            <Link to="/runners/setup" search={(previous: RootSearch) => previous} className="self-start text-muted-foreground underline decoration-muted-foreground/40 underline-offset-4 hover:text-foreground hover:decoration-foreground">
              Run these on a machine you own
            </Link>
          ) : null}
          {repo ? (
            <details>
              <summary className="cursor-default text-muted-foreground">All numbers</summary>
              <div className="pt-2">
                <AllNumbers repo={repo} days={days} />
              </div>
            </details>
          ) : null}
        </div>
      </PageBody>
    </>
  );
}
