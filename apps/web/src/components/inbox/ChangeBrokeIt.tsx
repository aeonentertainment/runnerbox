import type { InboxItem } from "@runnerbox/contracts";
import { useRange } from "../../hooks/useRange.ts";
import { useRuns } from "../../hooks/useRuns.ts";
import { useServerCapabilities } from "../../hooks/useServerCapabilities.ts";
import { CopyFixPrompt } from "../job/CopyFixPrompt.tsx";
import { FailingLines } from "../job/FailingLines.tsx";
import { FailureValues } from "../job/FailureValues.tsx";
import { Reading } from "../Reading.tsx";

// The fix for a failure the change may have caused: the failing test's values and the end of the
// failing step, both from one read of the log, then what to do and the prompt that does it. Read on the item's machine, inside its EnvironmentScope.
export function ChangeBrokeIt({ item, repo, jobId, environmentId }: { item: InboxItem; repo: string; jobId: number; environmentId: string }) {
  const { jobLog } = useServerCapabilities();
  const { days } = useRange();
  const run = useRuns(repo, days).data?.find((candidate) => candidate.jobId === jobId);
  return (
    <>
      <FailureValues repo={repo} jobId={jobId} fromLog={jobLog} />
      {jobLog ? <FailingLines environmentId={environmentId} repo={repo} jobId={jobId} /> : null}
      <Reading.Section heading="The fix">{item.action}</Reading.Section>
      {run ? (
        <Reading.Actions>
          <CopyFixPrompt environmentId={environmentId} run={run} />
        </Reading.Actions>
      ) : null}
    </>
  );
}
