import { Link } from "@tanstack/react-router";
import { GitPullRequest } from "lucide-react";
import { usePullRequestsEverywhere } from "../../hooks/usePullRequestsEverywhere.ts";
import type { RootSearch } from "../../lib/search.ts";

const keep = (previous: RootSearch) => previous;

// One line while no connected machine reviews any repository, gone once one does. The link to pick
// repositories shows only to a session that may turn review on.
export function ReviewOffLine() {
  const { machines } = usePullRequestsEverywhere();
  if (machines.length === 0 || machines.some(({ view }) => view.repos.some(({ review }) => review))) return null;
  return (
    <p className="flex items-center gap-2">
      <GitPullRequest className="size-3.5 shrink-0 text-muted-foreground" />
      <span>Code review is off.</span>
      {machines.some(({ view }) => view.canConfigure) ? (
        <Link to="/repos" search={keep} className="underline underline-offset-4 hover:text-muted-foreground">
          Pick repositories
        </Link>
      ) : null}
    </p>
  );
}
