import type { InboxItem } from "@runnerbox/contracts";
import { Link } from "@tanstack/react-router";
import type { RootSearch } from "../../lib/search.ts";
import { Reading } from "../Reading.tsx";

// The pull requests a review item names, each opening on Pull requests. Titles are GitHub's, shown as text.
export function ItemPulls({ repo, pulls }: { repo: string; pulls: NonNullable<InboxItem["pulls"]> }) {
  const [owner = "", name = ""] = repo.split("/");
  return (
    <Reading.Section heading={pulls.length === 1 ? "Pull request" : "Pull requests"}>
      <ul className="flex flex-col gap-1">
        {pulls.map((pull) => (
          <li key={pull.number} className="flex min-w-0 gap-2">
            <span className="shrink-0 text-muted-foreground tabular-nums">#{pull.number}</span>
            <Link to="/pulls/$owner/$name/$number" params={{ owner, name, number: String(pull.number) }} search={(previous: RootSearch) => previous} className="truncate underline-offset-4 hover:underline">
              {pull.title}
            </Link>
          </li>
        ))}
      </ul>
    </Reading.Section>
  );
}
