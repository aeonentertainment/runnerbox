import type { PullRequest, ReviewsView } from "@runnerbox/contracts";
import { useState } from "react";
import { usePullReviews } from "../../hooks/usePullReviews.ts";
import { appAtomRegistry } from "../../rpc/atomRegistry.ts";
import { pullReviewsAtom } from "../../state/reviews.ts";
import { Button } from "../ui/button.tsx";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty.tsx";
import { PullReview } from "./PullReview.tsx";

type Props = {
  readonly environmentId: string;
  readonly view: ReviewsView;
  readonly repo: string;
  readonly number: number;
  readonly start: () => Promise<unknown>;
  readonly stop: () => Promise<unknown>;
};

// A pull request no machine lists, as it isn't open, on a machine where its repository has reviews
// on. One that merged can still be reviewed as it merged; the server refuses one closed without
// merging, and says so. Its kept reviews show as an open one's do, from what the newest says of it.
export function NotOpenPull({ environmentId, view, repo, number, start, stop }: Props) {
  const kept = usePullReviews(environmentId, repo, number);
  const [error, setError] = useState<string | null>(null);
  // The machine's list doesn't have it, so its reviews are asked again here once a review starts or stops.
  const asked = (work: Promise<unknown>) => work.then(() => appAtomRegistry.refresh(pullReviewsAtom({ environmentId, repo, number })));
  const newest = kept.data?.reviews[0];
  if (newest !== undefined) {
    const pull: PullRequest = { repo, number, title: newest.title, author: newest.author, branch: newest.branch, base: newest.base, headSha: newest.headSha, draft: false, openedAt: newest.startedAt, updatedAt: newest.startedAt };
    return (
      <div className="min-h-0 flex-1 overflow-y-auto text-[13px]">
        <PullReview pull={pull} environmentId={environmentId} view={view} start={() => asked(start())} stop={() => asked(stop())} notOpen />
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
