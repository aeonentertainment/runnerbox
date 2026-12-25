import { Waiting } from "../components/Waiting.tsx";
import { Link, useParams } from "@tanstack/react-router";
import { CopyFixPrompt } from "../components/job/CopyFixPrompt.tsx";
import { FailingLines } from "../components/job/FailingLines.tsx";
import { FailureValues } from "../components/job/FailureValues.tsx";
import { JobLogView } from "../components/job/JobLogView.tsx";
import { RerunButton } from "../components/job/RerunButton.tsx";
import { JobResourcesView } from "../components/job/JobResourcesView.tsx";
import { PageBar } from "../components/PageBar.tsx";
import { RangeMenu } from "../components/RangeMenu.tsx";
import { Reading } from "../components/Reading.tsx";
import { ThreadColumn } from "../components/ThreadColumn.tsx";
import { Button } from "../components/ui/button.tsx";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../components/ui/empty.tsx";
import { useActiveEnvironment } from "../hooks/useEnvironment.ts";
import { useJobResources } from "../hooks/useJobResources.ts";
import { useRange } from "../hooks/useRange.ts";
import { useRepo } from "../hooks/useRepo.ts";
import { useRuns } from "../hooks/useRuns.ts";
import { useServerCapabilities } from "../hooks/useServerCapabilities.ts";
import { useOnlyUp } from "../hooks/useOnlyUp.ts";
import { useSignedInToGitHub } from "../hooks/useSignedInToGitHub.ts";
import type { useThread } from "../hooks/useThread.ts";
import { formatAge, jobName, runRef } from "../lib/format.ts";
import type { RootSearch } from "../lib/search.ts";
import { runHappened, VERDICT_ACTION, VERDICT_WHY } from "../lib/vocabulary.ts";

// Settings, GitHub, from a control that needs the sign-in, keeping the range and repository.
const signInLink = <Link to="/settings/github" search={(previous: RootSearch) => previous} />;
const LOG_SIGN_IN = (
  <Reading.Section heading="Log">
    <Link to="/settings/github" search={(previous: RootSearch) => previous} className="text-foreground underline-offset-4 hover:underline">
      Sign in to GitHub to see the log
    </Link>
  </Reading.Section>
);

// The agent is offered until the thread has started, where it may run.
const canAsk = (thread: ReturnType<typeof useThread>) => thread.view.items.length === 0 && thread.permitted && thread.provider?.available === true;

// One job attempt in the same reading column as an inbox item. A failure opens on its evidence:
// the failing test's values and the end of the failing step, then why and what to do.
export function RunPage() {
  const { jobId } = useParams({ strict: false });
  const { days } = useRange();
  const { repo, failed } = useRepo();
  const runs = useRuns(repo, days);
  const run = runs.data?.find((candidate) => String(candidate.jobId) === jobId);
  const resources = useJobResources(run);
  const { jobResources, jobLog, rerun } = useServerCapabilities();
  const environmentId = useActiveEnvironment().environment?.environmentId ?? "";
  // Rerun and the log go through the server's GitHub sign-in, so without one each says so in its
  // place. Signing in turns them into the controls; a late answer never takes the controls away.
  const signedIn = useOnlyUp(useSignedInToGitHub(), jobId ?? "");
  // Everything under What happened waits for the readings, so the page arrives whole and a finding
  // never replaces the verdict's words after it has drawn.
  const settled = !jobResources || resources.isSuccess || resources.isError;
  // A specific finding from the readings is the Why, with its own advice, in place of the verdict's.
  const finding = resources.data?.sentence?.advice ? { why: resources.data.sentence.text, action: resources.data.sentence.advice } : null;
  const runFailed = run?.conclusion === "failure" || run?.conclusion === "timed_out";
  // A failure the change may have caused is the change's author's to fix, with the prompt to do it.
  const inTheCode = runFailed && (run.verdict === "code" || run.verdict === "unconfirmed");
  // The range only finds the run, so it's offered only while the run isn't in it.
  const bar = (
    <PageBar title={run ? `${jobName(run)} ${runRef(run)}` : "Run"} width="readable" parent={{ to: "/runs", label: "Runs" }}>
      {run && rerun && signedIn ? <RerunButton key={run.jobId} environmentId={environmentId} repo={run.repo} jobId={run.jobId} primary={runFailed} /> : null}
      {run && rerun && signedIn === false ? (
        <Button size="xs" variant="outline" render={signInLink}>
          Sign in to rerun
        </Button>
      ) : null}
      {run ? null : <RangeMenu />}
    </PageBar>
  );
  if (!run) {
    return (
      <>
        {bar}
        {runs.data ? (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>This run isn't in the time range</EmptyTitle>
              <EmptyDescription>Pick a longer range, or open it from Runs.</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <Waiting failed={runs.isError || failed} />
        )}
      </>
    );
  }
  return (
    <>
      {bar}
      <ThreadColumn key={run.jobId} subject={{ _tag: "run", repo: run.repo, jobId: run.jobId }} title="This run" placeholder="Ask about this run">
        {(thread) => (
          <Reading.Root className="enter max-w-4xl">
            <Reading.Header>
              <Reading.Title>
                {jobName(run)} <span className="text-muted-foreground">{runRef(run)}{run.attempt > 1 ? `, attempt ${run.attempt}` : ""}</span>
              </Reading.Title>
              <Reading.Meta>{[run.repo, run.headSha?.slice(0, 7), `${formatAge(run.createdAt)} ago`].filter(Boolean).join(", ")}</Reading.Meta>
            </Reading.Header>
            <Reading.Section heading="What happened">{runHappened(run)}</Reading.Section>
            {runFailed && run.verdict !== "infra" ? <FailureValues repo={run.repo} jobId={run.jobId} fromLog={jobLog} /> : null}
            {/* A failure opens on its evidence, so the log is read as the page opens. */}
            {jobLog && runFailed && signedIn ? <FailingLines key={run.jobId} environmentId={environmentId} repo={run.repo} jobId={run.jobId} /> : null}
            {jobLog && runFailed && signedIn === false ? LOG_SIGN_IN : null}
            {!settled ? null : finding ? (
              <>
                <Reading.Section heading="Why">{finding.why}</Reading.Section>
                <Reading.Section heading="What you can do">{finding.action}</Reading.Section>
              </>
            ) : run.verdict ? (
              <>
                <Reading.Section heading="Why">{VERDICT_WHY[run.verdict]}</Reading.Section>
                <Reading.Section heading="What you can do">{VERDICT_ACTION[run.verdict]}</Reading.Section>
              </>
            ) : null}
            {settled && (inTheCode || canAsk(thread)) ? (
              <Reading.Actions>
                {inTheCode ? <CopyFixPrompt environmentId={environmentId} run={run} /> : null}
                {canAsk(thread) ? (
                  <Button size="sm" variant="outline" onClick={() => void thread.send(inTheCode ? "What in the change broke this, and how do I fix it?" : run.verdict ? "Is the verdict right, and what should I do?" : "Anything unusual about this run?")}>
                    Ask the agent
                  </Button>
                ) : null}
              </Reading.Actions>
            ) : null}
            {resources.data ? (
              <Reading.Section heading="Steps and what they used">
                <JobResourcesView resources={resources.data} sentenceShown={finding === null} />
              </Reading.Section>
            ) : null}
            {jobLog && !runFailed && signedIn ? (
              <Reading.Section heading="Log">
                <JobLogView key={run.jobId} environmentId={environmentId} repo={run.repo} jobId={run.jobId} />
              </Reading.Section>
            ) : null}
            {jobLog && !runFailed && signedIn === false ? LOG_SIGN_IN : null}
          </Reading.Root>
        )}
      </ThreadColumn>
    </>
  );
}
