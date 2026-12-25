import { useAtomValue } from "@effect/atom-react";
import type { JobRun } from "@runnerbox/contracts";
import { CAN_COPY, useCopyToClipboard } from "../../hooks/useCopyToClipboard.ts";
import { answerOf } from "../../lib/answer.ts";
import { failingTail, fixPrompt } from "../../lib/fixPrompt.ts";
import { jobFailureAtom, jobLogAtom } from "../../state/history.ts";
import { Button } from "../ui/button.tsx";
import { toastManager } from "../ui/toast.tsx";

// Copies what a coding agent needs to fix a check the change broke (fixPrompt). Without the log
// it still names the check, branch and commit.
export function CopyFixPrompt({ environmentId, run }: { environmentId: string; run: JobRun }) {
  const job = { environmentId, repo: run.repo, jobId: run.jobId };
  const log = answerOf(useAtomValue(jobLogAtom(job))).data;
  const failure = answerOf(useAtomValue(jobFailureAtom(job))).data ?? null;
  const { copyToClipboard, isCopied } = useCopyToClipboard({ onError: (error) => toastManager.add({ type: "error", title: "Couldn't copy", description: error.message }) });
  if (!CAN_COPY) return null;
  const copy = () => copyToClipboard(fixPrompt(run, failure, log ? failingTail(log, failure?.test ?? null) : null), undefined);
  return (
    <Button size="sm" variant="outline" onClick={copy}>
      {isCopied ? "Copied" : "Copy fix prompt"}
    </Button>
  );
}
