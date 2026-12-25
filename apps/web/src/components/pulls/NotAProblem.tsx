import { MAX_RULE_TEXT, notAProblemRule, type RepoMemory, type Review, type ReviewFinding } from "@runnerbox/contracts";
import { useRef, useState } from "react";
import { useReviewMemory } from "../../hooks/useReviewMemory.ts";
import { Button } from "../ui/button.tsx";
import { Input } from "../ui/input.tsx";

const MAX_REASON = 120;

// The rule kept for `text` on pull request `number`, from the rules the server answered with.
const keptRule = (memory: ReadonlyArray<RepoMemory>, repo: string, text: string, number: number) =>
  memory.find((each) => each.repo === repo)?.rules.findLast((rule) => rule.text === text && rule.from?.number === number);

const words = (cause: unknown) => (cause instanceof Error ? cause.message : "That didn't work.");

export type Kept = { readonly id: string; readonly reason: string };

// A finding the owner says isn't a problem becomes a rule for the repository's reviewer at once,
// in the drafted words the server matches to dismiss it on this pull request. It says what it did,
// can be undone, and takes an optional one-line reason, saved into that same rule by its ID in one
// call, so the rule is never deleted and remade. Undo forgets that rule; a refused Undo keeps it,
// and the control, with why. The rule it kept is held above it (`kept`, changed by `onKept`), so it
// stays with its finding when the finding is drawn somewhere else, as when the diff loads.
export function NotAProblem({ environmentId, review, finding, kept, onKept }: {
  environmentId: string;
  review: Pick<Review, "repo" | "number">;
  finding: ReviewFinding;
  kept: Kept | null;
  onKept: (change: (current: Kept | null) => Kept | null) => void;
}) {
  const { repo, number } = review;
  const { available, canReword, remember, forget, reword } = useReviewMemory(environmentId);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [reason, setReason] = useState(kept?.reason ?? "");
  // The reason being saved, so Enter and the blur after it save once, and the field as last typed,
  // which a save that returns after it changed sends again.
  const saving = useRef<string | null>(null);
  const typed = useRef(kept?.reason ?? "");
  if (!available) return null;
  const drafted = notAProblemRule(finding);
  // The reason fits after the drafted words within a rule's length.
  const room = Math.min(MAX_REASON, MAX_RULE_TEXT - drafted.length - 1);
  const run = (work: () => Promise<void>) => {
    setBusy(true);
    setProblem(null);
    void work()
      .catch((cause: unknown) => setProblem(words(cause)))
      .finally(() => setBusy(false));
  };
  const keep = () =>
    run(async () => {
      const rule = keptRule(await remember(repo, drafted, { number }), repo, drafted, number);
      if (!rule) throw new Error("The server didn't keep the rule.");
      onKept(() => ({ id: rule.id, reason: "" }));
    });
  if (kept === null) {
    return (
      <div className="flex items-center gap-2">
        <Button size="xs" variant="ghost-muted" className="mt-1 -ms-2 self-start" disabled={busy} onClick={keep}>
          Not a problem
        </Button>
        {problem ? <span className="text-destructive text-xs">{problem}</span> : null}
      </div>
    );
  }
  const undo = () =>
    run(async () => {
      await forget(repo, kept.id);
      onKept(() => null);
      setReason("");
      typed.current = "";
    });
  const save = (id: string, held: string) => {
    const why = typed.current.trim();
    if (saving.current !== null || why === held) return;
    saving.current = why;
    run(async () => {
      try {
        await reword(repo, id, why === "" ? drafted : `${drafted} ${why}`);
        // An Undo pressed meanwhile stands: the reason went to a rule since forgotten.
        onKept((current) => (current?.id === id ? { id, reason: why } : current));
      } finally {
        saving.current = null;
      }
      // Changed while that save was out, such as cleared and left: this is the reason to keep.
      if (typed.current.trim() !== why) save(id, why);
    });
  };
  const saveReason = () => save(kept.id, kept.reason);
  return (
    <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">
      <span className="text-muted-foreground">Won't be reported again in {repo}.</span>
      {/* Never held by a reason still saving: forgetting by the rule's ID wins whichever lands last. */}
      <Button size="xs" variant="ghost-muted" onClick={undo}>
        Undo
      </Button>
      {canReword && room > 0 ? (
        <Input
          size="sm"
          className="w-64"
          value={reason}
          maxLength={room}
          placeholder="Why, if you want to say"
          aria-label="Why it isn't a problem"
          onChange={(event) => {
            typed.current = event.target.value;
            setReason(event.target.value);
          }}
          onBlur={saveReason}
          onKeyDown={(event) => {
            if (event.key === "Enter") saveReason();
          }}
        />
      ) : null}
      {problem ? <span className="text-destructive">{problem}</span> : null}
    </div>
  );
}
