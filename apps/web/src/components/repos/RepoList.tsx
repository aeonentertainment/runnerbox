import type { ReviewRepo } from "@runnerbox/contracts";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { repoGroups, repoName } from "../../lib/repoGroups.ts";
import type { RootSearch } from "../../lib/search.ts";
import { cn } from "../../lib/utils.ts";
import { Input } from "../ui/input.tsx";
import { Switch } from "../ui/switch.tsx";
import { Toggle, ToggleGroup } from "../ui/toggle-group.tsx";

const keep = (previous: RootSearch) => previous;
const SHOWN = [
  ["all", "All"],
  ["on", "On"],
] as const;
type Shown = (typeof SHOWN)[number][0];
const isShown = (value: unknown): value is Shown => SHOWN.some(([each]) => each === value);

// Every repository the App can see, grouped by account, each with its review switch, or "on" and
// "off" in words for a session that may not change it. Picking one shows it beside the list.
// `selected` is the repository shown beside it; `wideOnly` when it's only the default a wide page
// opens, so a phone, which shows the list alone, highlights nothing. `pending` and `refusal` are
// each repository's switch request, from useRepoChanges.
export function RepoList({
  repos,
  selected,
  canConfigure,
  pending,
  refusal,
  onReview,
}: {
  repos: ReadonlyArray<ReviewRepo>;
  selected: { readonly repo: string; readonly wideOnly: boolean } | null;
  canConfigure: boolean;
  pending: (repo: string) => boolean;
  refusal: (repo: string) => string | null;
  onReview: (repo: string, review: boolean) => void;
}) {
  const [filter, setFilter] = useState("");
  const [shownOnly, setShownOnly] = useState<Shown>("all");
  const needle = filter.trim().toLowerCase();
  const shown = repos.filter(({ repo, review }) => (shownOnly === "all" || review) && (needle === "" || repo.toLowerCase().includes(needle)));
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <Input type="search" size="sm" value={filter} placeholder="Filter" aria-label="Filter repositories" onChange={(event) => setFilter(event.target.value)} />
        <ToggleGroup aria-label="Which repositories" size="sm" className="shrink-0" value={[shownOnly]} onValueChange={([next]) => isShown(next) && setShownOnly(next)}>
          {SHOWN.map(([value, label]) => (
            <Toggle key={value} value={value}>
              {label}
            </Toggle>
          ))}
        </ToggleGroup>
      </div>
      {shown.length === 0 ? <p className="px-2 text-muted-foreground">{shownOnly === "on" ? "No repository has review on." : "No repository matches."}</p> : null}
      {repoGroups(shown).map(({ owner, repos: inGroup }) => (
        <section key={owner} className="flex flex-col">
          <h2 className="px-2 pb-1 text-muted-foreground text-xs">
            {owner} · {inGroup.length === 1 ? "1 repository" : `${inGroup.length} repositories`}
          </h2>
          <ul className="flex flex-col">
            {inGroup.map(({ repo, review }) => {
              const current = selected?.repo === repo;
              const refused = refusal(repo);
              return (
                <li key={repo} className={cn("rounded-md px-2 py-1.5", current ? (selected.wideOnly ? "hover:bg-accent/50 md:bg-accent" : "bg-accent") : "hover:bg-accent/50")}>
                  <div className="flex items-center gap-2.5">
                    {canConfigure ? (
                      <Switch size="sm" checked={review} disabled={pending(repo)} aria-busy={pending(repo)} onCheckedChange={(next) => onReview(repo, next)} aria-label={`Review ${repo} in the list`} />
                    ) : (
                      <span className={cn("w-7 shrink-0 text-xs", review ? "text-foreground" : "text-muted-foreground")}>{review ? "on" : "off"}</span>
                    )}
                    <Link
                      to="/repos/$owner/$name"
                      params={{ owner, name: repoName(repo) }}
                      search={keep}
                      aria-current={current && !selected.wideOnly ? "page" : undefined}
                      className="min-w-0 flex-1 truncate outline-none focus-visible:underline"
                    >
                      {repoName(repo)}
                    </Link>
                  </div>
                  {refused ? <p className="pt-1 text-destructive text-xs">{refused}</p> : null}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}
