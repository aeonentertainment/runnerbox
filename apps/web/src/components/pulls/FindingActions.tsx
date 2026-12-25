import type { Review, ReviewFinding } from "@runnerbox/contracts";
import { CAN_COPY } from "../../hooks/useCopyToClipboard.ts";
import { KeyHint } from "../KeyHint.tsx";
import { Button } from "../ui/button.tsx";
import { NotAProblem } from "./NotAProblem.tsx";

// What the owner can do about one finding: copy a prompt for a coding agent to fix it, ask
// runnerbox's agent whether it holds and for a patch, or say it isn't a problem. The selected finding's are buttons with their keys; the others' are drawn as
// quiet links, so a review with many findings reads as findings, not as rows of buttons.
export function FindingActions({ environmentId, review, finding, selected, copied, canConfigure, onCopy, onAsk, canAsk }: {
  environmentId: string;
  review: Pick<Review, "repo" | "number">;
  finding: ReviewFinding;
  selected: boolean;
  copied: boolean;
  canConfigure: boolean;
  onCopy: () => void;
  onAsk: () => void;
  canAsk: boolean;
}) {
  const variant = selected ? "outline" : "ghost-muted";
  return (
    <>
      {CAN_COPY ? (
        <Button size="xs" variant={variant} onClick={onCopy}>
          {copied ? "Copied" : "Copy prompt"} {selected ? <KeyHint>C</KeyHint> : null}
        </Button>
      ) : null}
      {canAsk ? (
        <Button size="xs" variant={variant} onClick={onAsk}>
          Ask the agent {selected ? <KeyHint>A</KeyHint> : null}
        </Button>
      ) : null}
      {canConfigure ? <NotAProblem environmentId={environmentId} review={review} finding={finding} /> : null}
    </>
  );
}
