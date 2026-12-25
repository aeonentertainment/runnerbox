import { mayClear, type PullRequest, type ReviewSummary } from "@runnerbox/contracts";
import { Link } from "@tanstack/react-router";
import { formatAge } from "../../lib/format.ts";
import { repoName } from "../../lib/repoGroups.ts";
import type { RootSearch } from "../../lib/search.ts";
import { cn } from "../../lib/utils.ts";
import { SectionTitle } from "../runners/SectionTitle.tsx";

const keep = (previous: RootSearch) => previous;

// What a review came to, in a word or two and a tone.
function outcome(review: ReviewSummary) {
  switch (review.state) {
    case "queued":
      return { text: "waiting", tone: "text-muted-foreground" };
    case "running":
      return { text: "running", tone: "text-foreground" };
    case "failed":
      return { text: "failed", tone: "text-destructive" };
    case "stopped":
      return { text: "stopped", tone: "text-muted-foreground" };
    case "done":
      if (review.p1 > 0) return { text: `${review.p1} to fix`, tone: "text-destructive" };
      if (review.p2 > 0) return { text: `${review.p2} worth a look`, tone: "text-warning" };
      // A local model's finding nothing isn't an all-clear.
      return mayClear(review) ? { text: "clean", tone: "text-success" } : { text: "found nothing", tone: "text-muted-foreground" };
  }
}

// The newest review of each open pull request on one repository, newest first. Each opens the pull
// request under Pull requests.
export function RepoLastReviews({ repo, pulls }: { repo: string; pulls: ReadonlyArray<PullRequest> }) {
  const reviewed = pulls
    .flatMap((pull) => (pull.repo === repo && pull.review ? [{ pull, review: pull.review }] : []))
    .toSorted((a, b) => Date.parse(b.review.startedAt) - Date.parse(a.review.startedAt));
  if (reviewed.length === 0) return null;
  const done = reviewed.filter(({ review }) => review.state === "done").length;
  const running = reviewed.filter(({ review }) => review.state === "running").length;
  const [owner = ""] = repo.split("/");
  return (
    <section>
      <SectionTitle note={[done > 0 ? `${done} done` : null, running > 0 ? `${running} running` : null].filter(Boolean).join(", ")}>Last reviews</SectionTitle>
      <ul className="flex flex-col">
        {reviewed.map(({ pull, review }) => {
          const said = outcome(review);
          return (
            <li key={pull.number}>
              <Link
                to="/pulls/$owner/$name/$number"
                params={{ owner, name: repoName(repo), number: String(pull.number) }}
                search={keep}
                className="grid grid-cols-[3.5rem_minmax(0,1fr)_auto_2.5rem] items-baseline gap-x-3 py-1.5 hover:text-foreground"
              >
                <span className="text-muted-foreground tabular-nums">#{pull.number}</span>
                <span className="truncate">{pull.title}</span>
                <span className={cn("text-xs", said.tone)}>{said.text}</span>
                <span className="text-right text-muted-foreground text-xs tabular-nums">{formatAge(review.finishedAt ?? review.startedAt)}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
