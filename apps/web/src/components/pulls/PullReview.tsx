import { opensInBrowser } from "@runnerbox/client-runtime";
import { coverageLine, localResult, type PullRequest, type Review, type ReviewsView } from "@runnerbox/contracts";
import { useState } from "react";
import { CAN_COPY, useCopyToClipboard } from "../../hooks/useCopyToClipboard.ts";
import { useKeys } from "../../hooks/useKeys.ts";
import { usePullReviews } from "../../hooks/usePullReviews.ts";
import { formatAge, formatDuration } from "../../lib/format.ts";
import { pullSaid } from "../../lib/pullWords.ts";
import { fixPrompt, going, impactWords } from "../../lib/reviewWords.ts";
import { KeyHint } from "../KeyHint.tsx";
import { Reading } from "../Reading.tsx";
import { Button } from "../ui/button.tsx";
import { Menu, MenuItem, MenuItemDetail, MenuPopup, MenuTrigger } from "../ui/menu.tsx";
import { PullChecks } from "./PullChecks.tsx";
import { ReviewFindings } from "./ReviewFindings.tsx";
import { ReviewFlow } from "./ReviewFlow.tsx";
import { ReviewIssuesRead } from "./ReviewIssuesRead.tsx";
import { ReviewLinkedRead } from "./ReviewLinkedRead.tsx";

type Props = {
  readonly pull: PullRequest;
  // The machine that keeps this pull request's reviews, and its view.
  readonly environmentId: string;
  readonly view: ReviewsView;
  readonly start: () => Promise<unknown>;
  readonly stop: () => Promise<unknown>;
  // Merged or closed, so it has no checks to show and nobody still wants to merge it.
  readonly notOpen?: boolean;
  // Known to have merged, before any review after merging says so, and what to say before a review.
  readonly merged?: boolean;
  readonly said?: { readonly tone: string; readonly words: string };
};

const ago = (iso: string) => (Date.now() - Date.parse(iso) < 60_000 ? "just now" : `${formatAge(iso)} ago`);
const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

// What a review that isn't done has to say for itself.
function unfinished(review: Review) {
  if (review.state === "queued") return <p className="text-muted-foreground">Waiting for the review ahead of it.</p>;
  if (review.state === "running") return <p className="text-muted-foreground">Reviewing. Started {formatAge(review.startedAt)} ago.</p>;
  if (review.state === "stopped") return <p className="text-muted-foreground">Stopped before it finished.</p>;
  return <p className="text-destructive">{review.problem ?? "The review failed."}</p>;
}

// A review's verdict, its first word red when a finding must be fixed: the verb says what to do,
// and the rest reads as a sentence.
function Verdict({ verdict, urgent }: { verdict: string | null; urgent: boolean }) {
  if (verdict === null) return null;
  const space = verdict.indexOf(" ");
  const verb = space < 0 ? verdict : verdict.slice(0, space);
  return (
    <span className="font-semibold">
      <span className={urgent ? "text-destructive" : undefined}>{verb}</span>
      {space < 0 ? "" : verdict.slice(space)}
    </span>
  );
}

// Where a local model ran, as its account names it: this server's own machine, or another on the
// owner's network.
const LOOPBACK = /^(127\.|localhost(:|$)|\[::1\])/;
const ranAt = (at: string | undefined) => (at === undefined || LOOPBACK.test(at) ? "this server's machine" : at);

// What a local model's review says first: what it found, never an all-clear, and in one line what
// it didn't read or settle, when anything.
function LocalResult({ review }: { review: Review }) {
  const missed = review.coverage === undefined ? null : coverageLine(review.coverage);
  return (
    <p className="max-w-[72ch] text-[15px] leading-relaxed">
      <span className={`font-semibold ${review.findings.length > 0 ? "text-destructive" : ""}`}>{localResult(review)}</span>
      {missed === null ? null : <span className="text-warning"> {missed}</span>}
    </p>
  );
}

// Earlier findings a local model's review didn't check, kept apart from its own.
function Carried({ review }: { review: Review }) {
  if (review.carried === undefined || review.carried.length === 0) return null;
  return (
    <div className="flex flex-col gap-1 text-[13px]">
      <p className="text-muted-foreground">From earlier reviews, not checked again:</p>
      {review.carried.map((finding) => (
        <p key={`${finding.path}:${finding.startLine}:${finding.title}`}>
          <span className={finding.priority === "P1" ? "text-destructive" : "text-muted-foreground"}>{finding.priority}</span> {finding.title} <span className="font-mono text-muted-foreground">{finding.path}:{finding.startLine}</span>
        </p>
      ))}
    </div>
  );
}

// The line under a verdict: how sure, how far it reaches, what it read, where it was posted, then
// what it ran on.
function ReviewFacts({ review, view }: { review: Review; view: ReviewsView }) {
  return (
    <p className="flex flex-wrap gap-x-4 text-muted-foreground text-xs">
      {review.score !== null ? <span>Sure {review.score} of 5</span> : null}
      {review.impact ? <span>{impactWords[review.impact]} reach</span> : null}
      {/* A local model's count is of the change's own files, so it says nothing more was read. */}
      {review.filesRead > 0 && review.local === undefined ? <span>Read {plural(review.filesRead, "more file", "more files")}</span> : null}
      {/* The address is the server's word, so it's a link only when it's a GitHub page. */}
      {review.comment && opensInBrowser(review.comment.url) ? (
        <a href={review.comment.url} target="_blank" rel="noreferrer noopener" className="text-foreground underline-offset-4 hover:underline">
          Posted to GitHub
        </a>
      ) : review.commentProblem === undefined ? (
        <span>Not posted to GitHub</span>
      ) : null}
      {[review.commentProblem, review.botProblem, review.statusProblem].map((problem) => (problem ? <span key={problem} className="text-warning">{problem}</span> : null))}
      {review.local ? (
        <span>
          Read by {review.local.model} on {ranAt(review.local.at)}
        </span>
      ) : (
        <span>{view.models?.find((each) => each.id === review.model)?.label ?? review.model}</span>
      )}
      {review.finishedAt ? <span>took {formatDuration(Date.parse(review.finishedAt) - Date.parse(review.startedAt))}</span> : null}
      <span className="font-mono">{review.headSha.slice(0, 7)}</span>
    </p>
  );
}

// An opened pull request: where it stands and what to do first, what the change does, its checks,
// then what the review found in the diff itself, with the buttons held at the bottom. Older reviews
// of it can be picked. A server that only lists pull requests has no review to show.
export function PullReview({ pull, environmentId, view, start, stop, notOpen = false, merged: knownMerged = false, said: shownSaid }: Props) {
  const kept = usePullReviews(environmentId, pull.repo, pull.number);
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The pull request Review was last pressed on here, so a try the server's Claude account couldn't
  // run, which leaves no review behind, says why beside the button.
  const [pressedOn, setPressedOn] = useState<string | null>(null);
  const pullKey = `${pull.repo}#${pull.number}`;
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const reviews = kept.data?.reviews ?? [];
  const canReview = kept.data?.canReview ?? false;
  const newest = reviews[0];
  const review = reviews.find((each) => each.id === pickedId) ?? newest;
  const act = (work: Promise<unknown>) => {
    setError(null);
    setPickedId(null);
    work.catch((cause: unknown) => setError(cause instanceof Error ? cause.message : "That didn't work."));
  };
  const behind = review !== undefined && pull.headSha !== "" && pull.headSha !== review.headSha;
  const copyable = CAN_COPY && review?.state === "done" && review.findings.length > 0;
  const copy = () => copyable && copyToClipboard(fixPrompt(review));
  const again = () => {
    setPressedOn(pullKey);
    act(start());
  };
  const pausedSaid = pressedOn === pullKey && error === null && !going(newest) ? (view.paused ?? null) : null;
  useKeys({ f: copyable ? copy : null, r: canReview && !going(newest) ? again : null });
  const said = shownSaid ?? pullSaid(pull);
  const merged = knownMerged || reviews.some((each) => each.merged === true);
  return (
    <div className="flex min-h-full flex-col">
      <Reading.Root className="enter @container/reading mx-0 max-w-6xl flex-1 gap-5 pt-5 lg:px-10">
        <Reading.Header>
          <Reading.Title className="font-semibold text-[26px] leading-tight tracking-[-0.012em] max-sm:text-[22px]">
            {pull.title} <span className="font-normal text-muted-foreground">#{pull.number}</span>
          </Reading.Title>
          <Reading.Meta>
            {!notOpen ? `${pull.author} wants to merge ${pull.branch} into ${pull.base}` : merged ? `${pull.author}'s ${pull.branch} merged into ${pull.base}` : `${pull.author} asked to merge ${pull.branch} into ${pull.base}, and it isn't open`}
            {review ? ` · ${plural(review.changedFiles, "file", "files")}, +${review.additions} −${review.deletions}` : ""}
            {pull.draft ? " · draft" : ""}
          </Reading.Meta>
        </Reading.Header>
        {kept.error !== null && view.canReview !== undefined ? <p className="text-destructive">{kept.error instanceof Error ? kept.error.message : "Couldn't read the reviews."}</p> : null}
        {/* A merged one whose newest review read an earlier head says first that the head it merged with wasn't reviewed. */}
        {review !== undefined && behind && shownSaid ? (
          <p className="text-[15px]">
            <span className={`font-semibold ${said.tone}`}>{said.words}.</span>
          </p>
        ) : null}
        {review === undefined ? (
          <p className="text-[15px]">
            <span className={`font-semibold ${said.tone}`}>{said.words}.</span>
          </p>
        ) : review.state === "done" ? (
          <div className="flex flex-col gap-3">
            {review.local ? (
              <LocalResult review={review} />
            ) : (
              <p className="max-w-[72ch] text-[15px] leading-relaxed">
                <Verdict verdict={review.verdict} urgent={review.findings.some((finding) => finding.priority === "P1")} /> {review.summary} {review.reach}
              </p>
            )}
            <ReviewFacts review={review} view={view} />
            <ReviewIssuesRead review={review} />
            <ReviewLinkedRead review={review} />
            <Carried review={review} />
          </div>
        ) : (
          unfinished(review)
        )}
        {review?.merged ? <p className="text-muted-foreground">Reviewed after it merged, so what it found is already on {review.base}.</p> : null}
        {behind ? <p className="text-warning">The pull request has new commits since this review.</p> : null}
        {review?.flow && review.flow.length > 0 ? <ReviewFlow flow={review.flow} /> : null}
        {notOpen ? null : <PullChecks pull={pull} />}
        {review?.state === "done" ? <ReviewFindings key={review.id} environmentId={environmentId} review={review} canConfigure={view.canConfigure} behind={behind ? review.headSha.slice(0, 7) : null} /> : null}
      </Reading.Root>
      <div className="sticky bottom-0 bg-background px-6 py-3 lg:px-10">
        <div className="flex max-w-6xl flex-wrap items-center gap-2">
          {copyable ? (
            <Button size="sm" onClick={copy}>
              {isCopied ? "Copied" : review && review.findings.length > 1 ? `Copy all ${review.findings.length} as one prompt` : "Copy fix prompt"} <KeyHint>F</KeyHint>
            </Button>
          ) : null}
          {!canReview ? null : going(newest) ? (
            <Button size="sm" variant="ghost-muted" onClick={() => act(stop())}>
              Stop
            </Button>
          ) : (
            <Button size="sm" variant={copyable ? "ghost-muted" : "default"} onClick={again}>
              {newest ? "Review again" : "Review"} <KeyHint>R</KeyHint>
            </Button>
          )}
          <Button size="sm" variant="ghost-muted" render={<a href={`https://github.com/${pull.repo}/pull/${pull.number}`} target="_blank" rel="noreferrer noopener" />}>
            Open on GitHub
          </Button>
          {error ? <span className="text-destructive">{error}</span> : null}
          {pausedSaid ? <span className="text-destructive">{pausedSaid}</span> : null}
          {reviews.length > 1 && review ? (
            <Menu>
              {/* Short, so it stays on the bar's line beside Chat. */}
              <MenuTrigger render={<Button size="sm" variant="ghost-muted" className="ml-auto" aria-label={`Review ${reviews.length - reviews.indexOf(review)} of ${reviews.length}`} />}>
                {reviews.length - reviews.indexOf(review)} of {reviews.length}
              </MenuTrigger>
              <MenuPopup side="top" align="end">
                {reviews.map((each) => (
                  <MenuItem key={each.id} onClick={() => setPickedId(each.id)}>
                    {ago(each.startedAt)}, {each.state === "done" ? plural(each.findings.length, "finding", "findings") : each.state}
                    <MenuItemDetail>{each.headSha.slice(0, 7)}</MenuItemDetail>
                  </MenuItem>
                ))}
              </MenuPopup>
            </Menu>
          ) : null}
        </div>
      </div>
    </div>
  );
}
