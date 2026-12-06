import type { ReviewRepo } from "@runnerbox/contracts";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { repoGroups, repoName } from "../../lib/repoGroups.ts";
import type { RootSearch } from "../../lib/search.ts";
import { cn } from "../../lib/utils.ts";
import { Input } from "../ui/input.tsx";
import { Switch } from "../ui/switch.tsx";

const keep = (previous: RootSearch) => previous;

// Every repository the App can see, grouped by account, each with its review switch, or "on" and
// "off" in words for a session that may not change it. Picking one shows it beside the list.
export function RepoList({ repos, selected, canConfigure, onReview }: { repos: ReadonlyArray<ReviewRepo>; selected: string | null; canConfigure: boolean; onReview: (repo: string, review: boolean) => void }) {
  const [filter, setFilter] = useState("");
  const [onOnly, setOnOnly] = useState(false);
  const needle = filter.trim().toLowerCase();
  const shown = repos.filter(({ repo, review }) => (!onOnly || review) && (needle === "" || repo.toLowerCase().includes(needle)));
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <Input type="search" size="sm" value={filter} placeholder="Filter" aria-label="Filter repositories" onChange={(event) => setFilter(event.target.value)} />
        <div className="flex shrink-0 rounded-md bg-input/40 p-0.5 text-xs">
          {[false, true].map((value) => (
            <button key={String(value)} type="button" aria-pressed={onOnly === value} className={cn("rounded px-2 py-0.5", onOnly === value ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground")} onClick={() => setOnOnly(value)}>
              {value ? "On" : "All"}
            </button>
          ))}
        </div>
      </div>
      {shown.length === 0 ? <p className="px-2 text-muted-foreground">{onOnly ? "No repository has review on." : "No repository matches."}</p> : null}
      {repoGroups(shown).map(({ owner, repos: inGroup }) => (
        <section key={owner} className="flex flex-col">
          <h2 className="px-2 pb-1 text-muted-foreground text-xs">
            {owner} · {inGroup.length === 1 ? "1 repository" : `${inGroup.length} repositories`}
          </h2>
          <ul className="flex flex-col">
            {inGroup.map(({ repo, review }) => (
              <li key={repo} className={cn("flex items-center gap-2.5 rounded-md px-2 py-1.5", repo === selected ? "bg-accent" : "hover:bg-accent/50")}>
                {canConfigure ? (
                  <Switch size="sm" checked={review} onCheckedChange={(next) => onReview(repo, next)} aria-label={`Review ${repo}`} />
                ) : (
                  <span className={cn("w-7 shrink-0 text-xs", review ? "text-foreground" : "text-muted-foreground")}>{review ? "on" : "off"}</span>
                )}
                <Link
                  to="/repos/$owner/$name"
                  params={{ owner, name: repoName(repo) }}
                  search={keep}
                  aria-current={repo === selected ? "true" : undefined}
                  className="min-w-0 flex-1 truncate outline-none focus-visible:underline"
                >
                  {repoName(repo)}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
