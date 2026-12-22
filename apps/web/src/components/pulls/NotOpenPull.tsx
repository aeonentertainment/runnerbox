import { useAtomValue } from "@effect/atom-react";
import type { MergedPullRequest, PullRequest, ReviewsView } from "@runnerbox/contracts";
import { useState } from "react";
import { usePullReviews } from "../../hooks/usePullReviews.ts";
import { mergedAsPull, mergedSaid } from "../../lib/mergedWords.ts";
import { appAtomRegistry } from "../../rpc/atomRegistry.ts";
import { newestHolderAtom, pullReviewsAtom } from "../../state/reviews.ts";
import { Button } from "../ui/button.tsx";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty.tsx";
import { PullReview } from "./PullReview.tsx";

type Machine = { readonly environmentId: string; readonly view: ReviewsView };
type Props = {
  // The machines with its repository's reviews on, any this session may review on first.
  readonly machines: readonly [Machine, ...Machine[]];
  readonly repo: string;
  readonly number: number;
  // What the list has of it, when it merged owing a review or was reviewed after merging.
  readonly row?: MergedPullRequest | undefined;
  readonly start: (environmentId: string) => Promise<unknown>;
  readonly stop: (environmentId: string) => Promise<unknown>;
};

// A pull request no machine lists, as it isn't open. It's shown from the machine holding its newest
// review, as an open one is, or else the first that may review it, and only once every one of them
// has answered, so Review never starts on one machine without another's earlier findings.
export function NotOpenPull({ machines, repo, number, row, start, stop }: Props) {
  const { holder, answered } = useAtomValue(newestHolderAtom({ environmentIds: machines.map((machine) => machine.environmentId).join(" "), repo, number }));
  if (!answered) return null;
  const { environmentId, view } = machines.find((machine) => machine.environmentId === holder) ?? machines[0];
  return <OnMachine key={environmentId} environmentId={environmentId} view={view} repo={repo} number={number} row={row} start={() => start(environmentId)} stop={() => stop(environmentId)} />;
}

// One that merged can still be reviewed as it merged; the server refuses one closed without
// merging, and says so. Its kept reviews show as an open one's do, against the head it merged with
// when the list has it, or else what the newest review says of it.
function OnMachine({ environmentId, view, repo, number, row, start, stop }: Machine & { readonly repo: string; readonly number: number; readonly row?: MergedPullRequest | undefined; readonly start: () => Promise<unknown>; readonly stop: () => Promise<unknown> }) {
  const kept = usePullReviews(environmentId, repo, number);
  const [error, setError] = useState<string | null>(null);
  // The machine's list doesn't have it, so its reviews are asked again here once a review starts or stops.
  const asked = (work: Promise<unknown>) => work.then(() => appAtomRegistry.refresh(pullReviewsAtom({ environmentId, repo, number })));
  const newest = kept.data?.reviews[0];
  const pull: PullRequest | null =
    row !== undefined
      ? mergedAsPull(row)
      : newest !== undefined
        ? { repo, number, title: newest.title, author: newest.author, branch: newest.branch, base: newest.base, headSha: newest.headSha, draft: false, openedAt: newest.startedAt, updatedAt: newest.startedAt }
        : null;
  if (pull !== null) {
    return (
      <div className="min-h-0 flex-1 overflow-y-auto text-[13px]">
        <PullReview pull={pull} environmentId={environmentId} view={view} start={() => asked(start())} stop={() => asked(stop())} notOpen {...(row !== undefined ? { merged: true, said: mergedSaid(row) } : {})} />
      </div>
    );
  }
  const review = () => {
    setError(null);
    asked(start()).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : "That didn't work."));
  };
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>This pull request isn't open</EmptyTitle>
        <EmptyDescription>{kept.data?.canReview ? "If it merged, it can still be reviewed as it merged." : "It may have been merged or closed since."}</EmptyDescription>
      </EmptyHeader>
      {kept.data?.canReview ? (
        <EmptyContent>
          <Button size="sm" onClick={review}>
            Review
          </Button>
          {error ? <p className="text-destructive">{error}</p> : null}
        </EmptyContent>
      ) : null}
    </Empty>
  );
}
