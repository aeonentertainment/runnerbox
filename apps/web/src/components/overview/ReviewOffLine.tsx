import { Link } from "@tanstack/react-router";
import { GitPullRequest } from "lucide-react";
import { useActiveEnvironment } from "../../hooks/useEnvironment.ts";
import { usePullRequestsEverywhere } from "../../hooks/usePullRequestsEverywhere.ts";
import { reviewOff } from "../../lib/reviewOff.ts";
import type { RootSearch } from "../../lib/search.ts";

const keep = (previous: RootSearch) => previous;

// One line while no machine signed in to GitHub reviews any repository, gone once one does. The
// link to pick repositories shows only where the page it opens can act: see reviewOff.
export function ReviewOffLine() {
  const { machines } = usePullRequestsEverywhere();
  const { environment } = useActiveEnvironment();
  const off = reviewOff(machines, environment?.environmentId ?? null);
  if (off === null) return null;
  return (
    <p className="flex items-center gap-2">
      <GitPullRequest className="size-3.5 shrink-0 text-muted-foreground" />
      <span>Code review is off.</span>
      {off.pick ? (
        <Link to="/repos" search={keep} className="underline underline-offset-4 hover:text-muted-foreground">
          Pick repositories
        </Link>
      ) : null}
    </p>
  );
}
