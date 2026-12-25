import { useAtomValue } from "@effect/atom-react";
import { parsePatchFiles } from "@pierre/diffs";
import type { Review, ReviewFinding } from "@runnerbox/contracts";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { type KeyboardEvent, lazy, Suspense, useMemo, useState } from "react";
import { CAN_COPY, useCopyToClipboard } from "../../hooks/useCopyToClipboard.ts";
import { useAskAboutFinding } from "../../hooks/useAskAboutFinding.ts";
import { diffShows } from "../../lib/diffShows.ts";
import { findingPrompt, priorityWords } from "../../lib/reviewWords.ts";
import { reviewDiffAtom } from "../../state/reviews.ts";
import { KeyHint } from "../KeyHint.tsx";
import { toastManager } from "../ui/toast.tsx";
import { FindingActions } from "./FindingActions.tsx";
import { InlineFinding } from "./InlineFinding.tsx";
import type { Kept } from "./NotAProblem.tsx";
import type { LineFindings } from "./ReviewedDiff.tsx";

// The diff's highlighter is large, so it loads with the first review opened.
const ReviewedDiff = lazy(() => import("./ReviewedDiff.tsx"));

const TYPING = "input, textarea, select, [contenteditable='true']";
const failed = (cause: unknown) => toastManager.add({ type: "error", title: "That didn't work", description: cause instanceof Error ? cause.message : "" });

// Each finding's name, the same for the same finding when the review is fetched again, so what's
// selected, copied or kept follows the finding and not its place.
const keysOf = (findings: ReadonlyArray<ReviewFinding>) => {
  const seen = new Map<string, number>();
  return new Map(
    findings.map((finding) => {
      const name = JSON.stringify([finding.priority, finding.path, finding.startLine, finding.endLine, finding.title]);
      const count = seen.get(name) ?? 0;
      seen.set(name, count + 1);
      return [finding, `${name}${count}`];
    }),
  );
};

// What a review found, each finding at its line in the diff where this session may read it. A
// finding the diff can't show at its line, being outside the change, in a file it doesn't hold, or
// from an earlier commit whose lines may have moved, is told above it with where it was and its
// lines, as every finding is until the diff has loaded. One line first says how many there are to
// fix, and pressing it goes to the first. J and K select the next and previous while focus is in
// here, C copies the selected one's
// prompt and A asks the agent about it; none of them act from a text field. `behind` names the
// commit the review read when the pull request has moved on since.
export function ReviewFindings({ environmentId, review, canConfigure, behind }: { environmentId: string; review: Review; canConfigure: boolean; behind: string | null }) {
  const diff = useAtomValue(reviewDiffAtom({ environmentId, repo: review.repo, number: review.number, headSha: review.headSha }));
  const text = AsyncResult.isFailure(diff) ? null : Option.getOrNull(AsyncResult.value(diff));
  // Parsed once, here, and drawn from the same objects, so a finding is placed where the diff draws.
  const files = useMemo(() => (text === null ? null : parsePatchFiles(text).flatMap((patch) => patch.files)), [text]);
  const keys = useMemo(() => keysOf(review.findings), [review.findings]);
  const keyOf = (finding: ReviewFinding) => keys.get(finding) ?? "";
  const inline = (finding: ReviewFinding) => files !== null && finding.commit === undefined && diffShows(files, finding.path, finding.endLine);
  const elsewhere = review.findings.filter((finding) => !inline(finding));
  const placed = review.findings.filter(inline).toSorted((a, b) => (files ?? []).findIndex((file) => file.name === a.path) - (files ?? []).findIndex((file) => file.name === b.path) || a.endLine - b.endLine);
  const ordered = [...elsewhere, ...placed];
  // It opens on the first finding to fix, else the first, chosen once by its key, so the diff
  // loading and moving findings around never changes which one C and A act on.
  const firstToFix = review.findings.find((finding) => finding.priority === "P1");
  const [chosen, setChosen] = useState(() => {
    const opening = firstToFix ?? review.findings[0];
    return opening ? keyOf(opening) : null;
  });
  // Whether the owner has moved off the one it opened on.
  const [moved, setMoved] = useState(false);
  const current = (ordered.find((finding) => keyOf(finding) === chosen) ?? ordered[0]) ?? null;
  const selected = current === null ? -1 : ordered.indexOf(current);
  const fix = useAskAboutFinding(environmentId);
  const { copyToClipboard, isCopied } = useCopyToClipboard({ onError: failed });
  const [copied, setCopied] = useState<string | null>(null);
  const [kept, setKept] = useState<ReadonlyMap<string, Kept>>(new Map());
  const merged = review.merged === true;

  // The button says it copied once the write lands; a toast would sit over the Chat beside the review.
  const copy = (finding: ReviewFinding) =>
    void copyToClipboard(findingPrompt(review, finding), undefined).then((written) => {
      if (written) setCopied(keyOf(finding));
    });
  // Chat opens beside the review with the question in it, so nothing else needs saying.
  const ask = (finding: ReviewFinding) => void fix.ask(review, finding).catch(failed);
  const idOf = (finding: ReviewFinding) => `finding-${review.findings.indexOf(finding)}`;
  const select = (index: number) => {
    const finding = ordered[index];
    if (!finding) return;
    setChosen(keyOf(finding));
    setMoved(true);
    document.getElementById(idOf(finding))?.scrollIntoView({ block: "center" });
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.nativeEvent.isComposing || ordered.length === 0) return;
    if (event.target instanceof Element && event.target.closest(TYPING)) return;
    const key = /^Key[A-Z]$/.test(event.code) ? event.code.slice(3).toLowerCase() : event.key.toLowerCase();
    // The first J goes to the finding it opened on, which may be far down the page.
    const act = key === "j" ? () => select(!moved ? selected : Math.min(ordered.length - 1, selected + 1)) : key === "k" ? () => select(Math.max(0, selected - 1)) : key === "c" && current && CAN_COPY ? () => copy(current) : key === "a" && current && fix.available ? () => ask(current) : null;
    if (act === null) return;
    // Kept from the page's own keys, so J and K here move through findings, not pull requests.
    event.preventDefault();
    if (!event.repeat || key === "j" || key === "k") act();
  };
  const where = (finding: ReviewFinding) => {
    const at = `line ${finding.endLine}`;
    const from = finding.commit ? `, as of ${finding.commit.slice(0, 7)}` : behind ? `, from ${behind}` : "";
    if (inline(finding)) return `${at}${from}`;
    if (files === null) return `${finding.path}, ${at}${from}`;
    return `${finding.path}, ${at}${from}${finding.commit ? "" : files.some((file) => file.name === finding.path) ? ", outside the change" : ", not in the change"}`;
  };
  // `excerpt` while the diff that would draw its lines is still loading.
  const render = (finding: ReviewFinding, excerpt = !inline(finding)) => {
    const key = keyOf(finding);
    const isSelected = finding === current;
    return (
      <InlineFinding
        key={key}
        id={idOf(finding)}
        finding={finding}
        merged={merged}
        where={excerpt && inline(finding) ? `${finding.path}, ${where(finding)}` : where(finding)}
        selected={isSelected}
        onSelect={() => {
          setChosen(key);
          setMoved(true);
        }}
        code={excerpt}
        actions={
          <FindingActions
            environmentId={environmentId}
            review={review}
            finding={finding}
            selected={isSelected}
            copied={isCopied && copied === key}
            canConfigure={canConfigure}
            canAsk={fix.available}
            onCopy={() => copy(finding)}
            onAsk={() => ask(finding)}
            kept={kept.get(key) ?? null}
            onKept={(change) =>
              setKept((all) => {
                const next = new Map(all);
                const value = change(all.get(key) ?? null);
                if (value === null) next.delete(key);
                else next.set(key, value);
                return next;
              })
            }
          />
        }
      />
    );
  };
  const at = (path: string): ReadonlyArray<LineFindings> => [...Map.groupBy(placed.filter((finding) => finding.path === path), (finding) => finding.endLine).entries()].map(([line, findings]) => ({ line, findings }));
  const toFix = review.findings.filter((finding) => finding.priority === "P1").length;
  const toConsider = review.findings.length - toFix;
  if (review.findings.length === 0) return null;
  return (
    // Focusable, so the keyboard can land here and J and K follow. The selected finding's bar shows
    // where they are, so the region draws no ring of its own.
    <section aria-label="Findings" tabIndex={0} onKeyDown={onKeyDown} className="flex flex-col gap-3 outline-none">
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        {firstToFix ? (
          <button type="button" className="rounded-sm font-semibold outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring" onClick={() => select(ordered.indexOf(firstToFix))}>
            <span className="text-destructive">{toFix} to fix</span>
            {merged ? "" : " before merging"}
          </button>
        ) : null}
        {toConsider > 0 ? <span className="text-muted-foreground">{toConsider} to consider</span> : null}
        <span className="ms-auto flex gap-3 text-muted-foreground text-xs max-sm:hidden pointer-coarse:hidden">
          <span>
            <KeyHint>J</KeyHint> <KeyHint>K</KeyHint> next and previous
          </span>
          {CAN_COPY ? (
            <span>
              <KeyHint>C</KeyHint> copy prompt
            </span>
          ) : null}
          {fix.available ? (
            <span>
              <KeyHint>A</KeyHint> ask the agent
            </span>
          ) : null}
        </span>
      </div>
      {elsewhere.length > 0 ? <div className="flex flex-col">{elsewhere.map((finding) => render(finding))}</div> : null}
      {files !== null ? (
        <Suspense fallback={<div className="flex flex-col">{placed.map((finding) => render(finding, true))}</div>}>
          <ReviewedDiff files={files} at={at} render={(finding) => render(finding)} selected={current && inline(current) ? current : null} />
        </Suspense>
      ) : null}
      <p className="sr-only" aria-live="polite">
        {current ? `${priorityWords(current.priority, merged)}: ${current.title}, ${where(current)}` : ""}
      </p>
    </section>
  );
}
