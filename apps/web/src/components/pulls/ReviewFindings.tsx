import { useAtomValue } from "@effect/atom-react";
import type { Review, ReviewFinding } from "@runnerbox/contracts";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { type KeyboardEvent, lazy, Suspense, useMemo, useState } from "react";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard.ts";
import { useAskAboutFinding } from "../../hooks/useAskAboutFinding.ts";
import { diffRanges, showsLine } from "../../lib/diffRanges.ts";
import { findingPrompt, priorityWords } from "../../lib/reviewWords.ts";
import { reviewDiffAtom } from "../../state/reviews.ts";
import { KeyHint } from "../KeyHint.tsx";
import { toastManager } from "../ui/toast.tsx";
import { FindingActions } from "./FindingActions.tsx";
import { InlineFinding } from "./InlineFinding.tsx";
import type { LineFindings } from "./ReviewedDiff.tsx";

// The diff's highlighter is large, so it loads with the first review opened.
const ReviewedDiff = lazy(() => import("./ReviewedDiff.tsx"));

const TYPING = "input, textarea, select, [contenteditable='true']";
const idOf = (index: number) => `finding-${index}`;
const failed = (cause: unknown) => toastManager.add({ type: "error", title: "That didn't work", description: cause instanceof Error ? cause.message : "" });

// What a review found, each finding at its line in the diff where this session may read it. A
// finding the diff can't show at its line, being outside the change, in a file it doesn't hold, or
// from an earlier commit whose lines may have moved, is told above it with where it was. One line
// first says how many there are to fix. J and K select the next and previous while focus is in
// here, C copies the selected one's prompt and A asks the agent about it; none of them act from a text
// field. `behind` names the commit the review read when the pull request has moved on since.
export function ReviewFindings({ environmentId, review, canConfigure, behind }: { environmentId: string; review: Review; canConfigure: boolean; behind: string | null }) {
  const diff = useAtomValue(reviewDiffAtom({ environmentId, repo: review.repo, number: review.number, headSha: review.headSha }));
  const text = AsyncResult.isFailure(diff) ? null : Option.getOrNull(AsyncResult.value(diff));
  const ranges = useMemo(() => (text === null ? new Map<string, Array<readonly [number, number]>>() : diffRanges(text)), [text]);
  const files = [...ranges.keys()];
  const inline = (finding: ReviewFinding) => text !== null && finding.commit === undefined && showsLine(ranges, finding.path, finding.endLine);
  const elsewhere = review.findings.filter((finding) => !inline(finding));
  const placed = review.findings.filter(inline).toSorted((a, b) => files.indexOf(a.path) - files.indexOf(b.path) || a.endLine - b.endLine);
  const ordered = [...elsewhere, ...placed];
  // Held by the finding, not its place, which changes once the diff has loaded. It opens on the
  // first finding to fix, else the first.
  const [chosen, setChosen] = useState<ReviewFinding | null>(null);
  const current = (chosen && ordered.includes(chosen) ? chosen : (ordered.find((finding) => finding.priority === "P1") ?? ordered[0])) ?? null;
  const selected = current === null ? -1 : ordered.indexOf(current);
  const setSelected = (index: number) => setChosen(ordered[index] ?? null);
  const fix = useAskAboutFinding(environmentId);
  const { copyToClipboard, isCopied } = useCopyToClipboard({ onError: failed });
  const [copied, setCopied] = useState<ReviewFinding | null>(null);
  const merged = review.merged === true;
  if (AsyncResult.isInitial(diff)) return null;

  // The button says it copied; a toast would sit over the Chat beside the review.
  const copy = (finding: ReviewFinding) => {
    copyToClipboard(findingPrompt(review, finding), undefined);
    setCopied(finding);
  };
  // Chat opens beside the review with the question in it, so nothing else needs saying.
  const ask = (finding: ReviewFinding) => void fix.ask(review, finding).catch(failed);
  const select = (index: number) => {
    setSelected(index);
    document.getElementById(idOf(index))?.scrollIntoView({ block: "center" });
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.nativeEvent.isComposing || ordered.length === 0) return;
    if (event.target instanceof Element && event.target.closest(TYPING)) return;
    const key = /^Key[A-Z]$/.test(event.code) ? event.code.slice(3).toLowerCase() : event.key.toLowerCase();
    const act = key === "j" ? () => select(Math.min(ordered.length - 1, selected + 1)) : key === "k" ? () => select(Math.max(0, selected - 1)) : key === "c" && current ? () => copy(current) : key === "a" && current && fix.available ? () => ask(current) : null;
    if (act === null) return;
    // Kept from the page's own keys, so J and K here move through findings, not pull requests.
    event.preventDefault();
    if (!event.repeat || key === "j" || key === "k") act();
  };
  const where = (finding: ReviewFinding) => {
    const at = `line ${finding.endLine}`;
    const from = finding.commit ? `, as of ${finding.commit.slice(0, 7)}` : behind ? `, from ${behind}` : "";
    if (inline(finding)) return `${at}${from}`;
    if (text === null) return `${finding.path}, ${at}${from}`;
    return `${finding.path}, ${at}${from}${finding.commit ? "" : ranges.has(finding.path) ? ", outside the change" : ", not in the change"}`;
  };
  const render = (finding: ReviewFinding) => {
    const index = ordered.indexOf(finding);
    return (
      <InlineFinding
        key={idOf(index)}
        id={idOf(index)}
        finding={finding}
        merged={merged}
        where={where(finding)}
        selected={index === selected}
        onSelect={() => setSelected(index)}
        code={!inline(finding)}
        actions={<FindingActions environmentId={environmentId} review={review} finding={finding} selected={index === selected} copied={isCopied && copied === finding} canConfigure={canConfigure} canAsk={fix.available} onCopy={() => copy(finding)} onAsk={() => ask(finding)} />}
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
        {toFix > 0 ? (
          <span className="font-semibold">
            <span className="text-destructive">{toFix} to fix</span>
            {merged ? "" : " before merging"}
          </span>
        ) : null}
        {toConsider > 0 ? <span className="text-muted-foreground">{toConsider} to consider</span> : null}
        <span className="ms-auto flex gap-3 text-muted-foreground text-xs max-sm:hidden pointer-coarse:hidden">
          <span>
            <KeyHint>J</KeyHint> <KeyHint>K</KeyHint> next and previous
          </span>
          <span>
            <KeyHint>C</KeyHint> copy prompt
          </span>
          {fix.available ? (
            <span>
              <KeyHint>A</KeyHint> ask the agent
            </span>
          ) : null}
        </span>
      </div>
      {elsewhere.length > 0 ? <div className="flex flex-col">{elsewhere.map(render)}</div> : null}
      {text !== null ? (
        <Suspense fallback={<div className="flex flex-col">{placed.map(render)}</div>}>
          <ReviewedDiff diff={text} at={at} render={render} selected={current && inline(current) ? current : null} />
        </Suspense>
      ) : null}
      <p className="sr-only" aria-live="polite">
        {current ? `${priorityWords(current.priority, merged)}: ${current.title}, ${where(current)}` : ""}
      </p>
    </section>
  );
}
