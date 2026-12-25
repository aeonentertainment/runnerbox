import { MAX_RULE_TEXT, notAProblemRule, type RepoMemory, type Review, type ReviewFinding } from "@runnerbox/contracts";
import { useState } from "react";
import { useReviewMemory } from "../../hooks/useReviewMemory.ts";
import { Button } from "../ui/button.tsx";
import { Input } from "../ui/input.tsx";

const MAX_REASON = 120;

// The rule kept for `text` on pull request `number`, from the rules the server answered with.
const keptRule = (memory: ReadonlyArray<RepoMemory>, repo: string, text: string, number: number) =>
  memory.find((each) => each.repo === repo)?.rules.findLast((rule) => rule.text === text && rule.from?.number === number);

type State = { readonly kind: "idle" | "saving" } | { readonly kind: "kept"; readonly id: string; readonly reason: string } | { readonly kind: "failed"; readonly why: string };

// A finding the owner says isn't a problem becomes a rule for the repository's reviewer at once,
// in the drafted words the server matches to dismiss it on this pull request. It says what it did,
// can be undone, and takes an optional one-line reason, kept after the drafted words.
export function NotAProblem({ environmentId, review, finding }: { environmentId: string; review: Pick<Review, "repo" | "number">; finding: ReviewFinding }) {
  const { repo, number } = review;
  const { available, remember, forget } = useReviewMemory(environmentId);
  const [state, setState] = useState<State>({ kind: "idle" });
  const [reason, setReason] = useState("");
  if (!available) return null;
  const drafted = notAProblemRule(finding);
  // The reason fits after the drafted words within a rule's length.
  const room = Math.min(MAX_REASON, MAX_RULE_TEXT - drafted.length - 1);
  const failed = (cause: unknown) => setState({ kind: "failed", why: cause instanceof Error ? cause.message : "That didn't work." });
  const keep = (why: string) => {
    const text = why === "" ? drafted : `${drafted} ${why}`;
    return remember(repo, text, { number }).then((memory) => {
      const rule = keptRule(memory, repo, text, number);
      if (rule) setState({ kind: "kept", id: rule.id, reason: why });
      else failed(new Error("The server didn't keep the rule."));
    });
  };
  if (state.kind === "kept") {
    const undo = () => void forget(repo, state.id).then(() => setState({ kind: "idle" }), failed);
    // A reason replaces the kept rule with the same words and the reason after them.
    const saveReason = () => {
      const why = reason.trim();
      if (why === state.reason) return;
      void forget(repo, state.id).then(() => keep(why)).catch(failed);
    };
    return (
      <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">
        <span className="text-muted-foreground">Won't be reported again in {repo}.</span>
        <Button size="xs" variant="ghost-muted" onClick={undo}>
          Undo
        </Button>
        {room > 0 ? (
          <Input
            size="sm"
            className="w-64"
            value={reason}
            maxLength={room}
            placeholder="Why, if you want to say"
            aria-label="Why it isn't a problem"
            onChange={(event) => setReason(event.target.value)}
            onBlur={saveReason}
            onKeyDown={(event) => {
              if (event.key === "Enter") saveReason();
            }}
          />
        ) : null}
      </div>
    );
  }
  return (
    <div className="flex items-center gap-2">
      <Button
        size="xs"
        variant="ghost-muted"
        className="mt-1 -ms-2 self-start"
        disabled={state.kind === "saving"}
        onClick={() => {
          setState({ kind: "saving" });
          void keep("").catch(failed);
        }}
      >
        Not a problem
      </Button>
      {state.kind === "failed" ? <span className="text-destructive text-xs">{state.why}</span> : null}
    </div>
  );
}
