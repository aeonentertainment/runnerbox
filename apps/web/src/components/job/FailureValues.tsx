import type { JobFailure } from "@runnerbox/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useActiveEnvironment } from "../../hooks/useEnvironment.ts";
import { answerOf } from "../../lib/answer.ts";
import { splitDifference } from "../../lib/splitDifference.ts";
import { jobFailureAtom, jobLogAtom } from "../../state/history.ts";

function Value({ parts: [before, own, after], bad }: { parts: readonly [string, string, string]; bad: boolean }) {
  return (
    <dd className="break-all font-mono text-[21px] text-muted-foreground leading-snug">
      {before}
      <b className={bad ? "text-destructive" : "text-foreground"}>{own}</b>
      {after}
    </dd>
  );
}

type Job = { readonly repo: string; readonly jobId: number };

// The failing test a job's log names, with what it expected and what it got, the part that differs
// standing out. Read from the log on GitHub, so it shows up a moment after the page, and not at all
// when the log is gone, can't be read or doesn't say. `fromLog` is for a page that reads the whole
// log anyway: the values come with it, so they and the lines shown are one failure, read once. An
// older server's log doesn't carry them, so they're asked for.
export function FailureValues({ repo, jobId, fromLog = false }: Job & { fromLog?: boolean }) {
  return fromLog ? <FromLog repo={repo} jobId={jobId} /> : <Asked repo={repo} jobId={jobId} />;
}

function FromLog({ repo, jobId }: Job) {
  const environmentId = useActiveEnvironment().environment?.environmentId ?? "";
  const log = answerOf(useAtomValue(jobLogAtom({ environmentId, repo, jobId }))).data;
  if (!log) return null;
  if (log.failure === undefined) return <Asked repo={repo} jobId={jobId} />;
  return log.failure ? <Values failure={log.failure} /> : null;
}

function Asked({ repo, jobId }: Job) {
  const environmentId = useActiveEnvironment().environment?.environmentId ?? "";
  const failure = answerOf(useAtomValue(jobFailureAtom({ environmentId, repo, jobId }))).data;
  return failure ? <Values failure={failure} /> : null;
}

function Values({ failure }: { failure: JobFailure }) {
  const [expected, received] = splitDifference(failure.expected, failure.received);
  return (
    <section className="enter flex flex-col gap-1.5">
      <p className="font-medium">{failure.test}</p>
      <dl className="flex flex-wrap items-baseline gap-x-10 gap-y-1 [&>div]:flex [&>div]:items-baseline [&>div]:gap-3">
        <div>
          <dt className="text-muted-foreground">expected</dt>
          <Value parts={expected} bad={false} />
        </div>
        <div>
          <dt className="text-muted-foreground">received</dt>
          <Value parts={received} bad />
        </div>
      </dl>
    </section>
  );
}
