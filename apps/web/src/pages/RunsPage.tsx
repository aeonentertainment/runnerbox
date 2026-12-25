import { Waiting } from "../components/Waiting.tsx";
import type { JobRun } from "@runnerbox/contracts";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { DurationStrip } from "../components/DurationStrip.tsx";
import { NoHistory } from "../components/NoHistory.tsx";
import { PageBar } from "../components/PageBar.tsx";
import { PageBody } from "../components/PageBody.tsx";
import { RangeMenu } from "../components/RangeMenu.tsx";
import { RepoPicker } from "../components/RepoPicker.tsx";
import { Input } from "../components/ui/input.tsx";
import { Toggle, ToggleGroup } from "../components/ui/toggle-group.tsx";
import { useDrawnRows } from "../hooks/useDrawnRows.ts";
import { useRange } from "../hooks/useRange.ts";
import { useHistoryReading } from "../hooks/useHistoryReading.ts";
import { useRepo } from "../hooks/useRepo.ts";
import { useRuns } from "../hooks/useRuns.ts";
import { formatAge, formatDuration, jobName, runRef } from "../lib/format.ts";
import type { RootSearch } from "../lib/search.ts";
import { VERDICT_WORDS } from "../lib/vocabulary.ts";

const VERDICT_COLOR = { code: "text-destructive", infra: "text-warning", flaky: "text-warning", unconfirmed: "text-muted-foreground" } as const;

type RunState = "waiting" | "passed" | "failed" | "other";
const stateOf = (run: JobRun): RunState => {
  if (run.runner === null && run.conclusion !== "skipped") return "waiting";
  if (run.conclusion === "success") return "passed";
  if (run.conclusion === "failure" || run.conclusion === "timed_out") return "failed";
  return "other";
};
const MARK = { waiting: ["○", "text-muted-foreground"], passed: ["✓", "text-success"], failed: ["✕", "text-destructive"], other: ["–", "text-muted-foreground"] } as const;

function Status({ run }: { run: JobRun }) {
  const [mark, tone] = MARK[stateOf(run)];
  const state = stateOf(run);
  return (
    <span role="img" aria-label={state === "other" ? (run.conclusion ?? "unknown") : state} className={tone}>
      {mark}
    </span>
  );
}

const SHOWN = [
  ["all", "All"],
  ["failed", "Failed"],
  ["passed", "Passed"],
] as const;
type Shown = (typeof SHOWN)[number][0];
const isShown = (value: unknown): value is Shown => SHOWN.some(([shown]) => shown === value);

// What a narrow window leaves out. A run's own page has all of it.
const WIDE = "max-lg:hidden";
const th = "py-1.5 pr-4 text-left font-normal text-muted-foreground";

export function RunsPage() {
  const { days } = useRange();
  const { repo, loaded, failed } = useRepo();
  const [filter, setFilter] = useState("");
  const [shown, setShown] = useState<Shown>("all");
  const navigate = useNavigate();
  const runs = useRuns(repo, days);
  const { reading, line } = useHistoryReading(repo);
  const needle = filter.trim().toLowerCase();
  const rows = (runs.data ?? []).filter((run) => (shown === "all" || stateOf(run) === shown) && (!needle || `${jobName(run)} ${run.branch ?? ""} ${run.runnerType}`.toLowerCase().includes(needle)));
  // Past a few hundred rows a week's table is thousands of nodes, so it draws as it scrolls.
  const { drawn, hidden, marker, showAll } = useDrawnRows(rows, `${repo}\0${days}\0${shown}\0${needle}`);
  const bar = (
    <PageBar title="Runs">
      {repo ? (
        <ToggleGroup aria-label="Which runs" size="sm" value={[shown]} onValueChange={([next]) => isShown(next) && setShown(next)}>
          {SHOWN.map(([value, label]) => (
            <Toggle key={value} value={value}>
              {label}
            </Toggle>
          ))}
        </ToggleGroup>
      ) : null}
      {repo ? <Input value={filter} onValueChange={setFilter} placeholder="Filter by job, branch or runner" className="w-64 max-sm:hidden" size="sm" /> : null}
      <RepoPicker />
      <RangeMenu />
    </PageBar>
  );
  if (loaded && !repo) {
    return (
      <>
        {bar}
        <PageBody width="expanded">
          <NoHistory />
        </PageBody>
      </>
    );
  }
  if (!runs.data) {
    return (
      <>
        {bar}
        <Waiting failed={runs.isError || failed} />
      </>
    );
  }
  const open = (jobId: number) => void navigate({ to: "/runs/$jobId", params: { jobId: String(jobId) }, search: (previous: RootSearch) => previous });
  return (
    <>
      {bar}
      <PageBody width="expanded" className="gap-3">
        {reading ? <p className="text-muted-foreground">{line}</p> : null}
        {rows.length > 0 ? <DurationStrip runs={rows} days={days} onSelect={open} /> : null}
        <table className="w-full border-collapse">
          <thead>
            <tr>
              <th className={`${th} w-8`}>
                <span className="sr-only">Result</span>
              </th>
              <th className={th}>Job</th>
              <th className={th}>Branch</th>
              <th className={`${th} ${WIDE}`}>Runner</th>
              <th className={`${th} ${WIDE}`}>Commit</th>
              <th className={`${th} ${WIDE}`}>Run</th>
              <th className={`${th} max-sm:hidden`}>Started</th>
              <th className={`${th} ${WIDE} text-right`}>Waited</th>
              <th className={`${th} text-right`}>Took</th>
              <th className={`${th} pr-0`}>Cause</th>
            </tr>
          </thead>
          <tbody>
            {drawn.map((run) => (
              // The job's name is the link, for a keyboard; a press anywhere else on the row opens it too.
              <tr key={run.jobId} onClick={(event) => event.defaultPrevented || open(run.jobId)} className="cursor-pointer hover:bg-surface has-focus-visible:bg-surface">
                <td className="py-1"><Status run={run} /></td>
                <td className="py-1 pr-4 whitespace-nowrap">
                  <Link to="/runs/$jobId" params={{ jobId: String(run.jobId) }} search={(previous: RootSearch) => previous} className="rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    {jobName(run)}
                  </Link>
                </td>
                <td className="max-w-64 truncate py-1 pr-4 text-muted-foreground max-sm:max-w-20">{run.branch}</td>
                <td className={`${WIDE} py-1 pr-4 whitespace-nowrap`}>{run.runnerType}</td>
                <td className={`${WIDE} py-1 pr-4 font-mono text-[12px] text-muted-foreground`}>{run.headSha?.slice(0, 7) ?? "-"}</td>
                <td className={`${WIDE} py-1 pr-4 font-mono text-[12px] whitespace-nowrap text-muted-foreground`}>{runRef(run)}{run.attempt > 1 ? ` attempt ${run.attempt}` : ""}</td>
                <td className="py-1 pr-4 whitespace-nowrap text-muted-foreground max-sm:hidden">{formatAge(run.createdAt)} ago</td>
                <td className={`${WIDE} py-1 pr-4 text-right whitespace-nowrap text-muted-foreground tabular-nums`}>{formatDuration(run.queueMs)}</td>
                <td className="py-1 pr-4 text-right whitespace-nowrap tabular-nums">{run.runner === null ? "-" : formatDuration(run.durationMs)}</td>
                <td className="py-1 whitespace-nowrap">{run.verdict ? <span className={VERDICT_COLOR[run.verdict]}>{VERDICT_WORDS[run.verdict]}</span> : run.starved ? <span className="text-muted-foreground">no runner came</span> : null}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {/* The browser's find sees only drawn rows, so it says how many aren't yet, with the way to draw them. */}
        <div ref={marker} aria-hidden />
        {hidden > 0 ? (
          <p className="text-muted-foreground text-xs">
            {hidden.toLocaleString()} older runs draw as you scroll, so the browser's find doesn't see them yet.{" "}
            <button type="button" className="text-foreground underline-offset-4 hover:underline" onClick={showAll}>
              Show all
            </button>
          </p>
        ) : null}
        {rows.length === 0 && runs.data.length > 0 ? <p className="text-muted-foreground">No run matches.</p> : null}
        {runs.data.length === 0 && !reading ? <p className="text-muted-foreground">No jobs ran in this repository in this time.{line ? ` ${line}` : ""}</p> : null}
      </PageBody>
    </>
  );
}
