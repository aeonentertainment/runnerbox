import { Waiting } from "../components/Waiting.tsx";
import { useAtomValue } from "@effect/atom-react";
import { DEFAULT_REVIEW_LIMITS, type ReviewsView } from "@runnerbox/contracts";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { Fragment, useState } from "react";
import { ListDetail } from "../components/ListDetail.tsx";
import { ListHeader } from "../components/ListHeader.tsx";
import { PageBar } from "../components/PageBar.tsx";
import { PageBody } from "../components/PageBody.tsx";
import { type PullFilter, PullFilters } from "../components/pulls/PullFilters.tsx";
import { NotOpenPull } from "../components/pulls/NotOpenPull.tsx";
import { PullReview } from "../components/pulls/PullReview.tsx";
import { PullRow } from "../components/pulls/PullRow.tsx";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../components/ui/empty.tsx";
import { useKeys } from "../hooks/useKeys.ts";
import { usePullRequestsEverywhere } from "../hooks/usePullRequestsEverywhere.ts";
import { mergedAsPull, mergedSaid } from "../lib/mergedWords.ts";
import { standingOf } from "../lib/pullStanding.ts";
import type { RootSearch } from "../lib/search.ts";
import { loginsAtom } from "../state/github.ts";

// Why there's nothing to list on any machine, and the page that fixes it.
function nothingToShow(views: ReadonlyArray<ReviewsView>) {
  if (views.every((view) => view.app === null)) return { why: "Sign the server in to GitHub to see pull requests here.", fix: "/settings/github", action: "Open Settings" } as const;
  if (!views.some((view) => view.repos.some((repo) => repo.review))) return { why: "No repository has reviews turned on.", fix: "/repos", action: "Pick repositories" } as const;
  return null;
}

// The open pull requests on every connected machine's repositories with reviews on, by repository,
// then those that merged owing a review or were reviewed after merging, with the one in the URL, or
// else the first, in full beside them.
export function PullRequestsPage() {
  const { machines, pulls, merged, refused, start, stop } = usePullRequestsEverywhere();
  // "Yours" is any login a machine is signed in to GitHub as.
  const logins = new Set([...useAtomValue(loginsAtom).values()].map((login) => login.toLowerCase()));
  const navigate = useNavigate();
  const { owner, name, number } = useParams({ strict: false });
  const openedKey = owner && name && number ? `${owner}/${name}#${number}` : null;
  const [filter, setFilter] = useState<PullFilter>({ repo: null, yours: false, standing: null });
  if (machines.length === 0) {
    return (
      <>
        <PageBar title="Pull requests" />
        {refused ? (
          <PageBody width="expanded">
            <p className="text-muted-foreground">This server is older than reviews. Update it from Settings, under About.</p>
          </PageBody>
        ) : (
          <Waiting />
        )}
      </>
    );
  }
  const views = machines.map((machine) => machine.view);
  const blocked = nothingToShow(views);
  const repos = [...new Set(views.flatMap((view) => view.repos.filter((repo) => repo.review).map((repo) => repo.repo)))].toSorted();
  const yours = filter.yours && logins.size > 0;
  const inScope = ({ repo, author }: { readonly repo: string; readonly author: string }) => (filter.repo === null || repo === filter.repo) && (!yours || logins.has(author.toLowerCase()));
  const scoped = pulls.filter(({ pull }) => inScope(pull));
  const rows = scoped.filter(({ pull }) => filter.standing === null || standingOf(pull) === filter.standing);
  const groups = Map.groupBy(rows, ({ pull }) => pull.repo);
  const mergedRows = merged.filter(({ row }) => inScope(row) && (filter.standing === null || mergedSaid(row).standing === filter.standing));
  const mergedGroups = Map.groupBy(mergedRows, ({ row }) => row.repo);
  const pausedAt = (count: number) => (count === 1 ? "1 review has started on its own" : `${count} reviews have started on their own`);
  // A machine's note is named after it once there's more than one.
  const named = (label: string, text: string) => (machines.length > 1 ? `${label}: ${text}` : text);
  // Every listed row in order, open then merged, which J and K step through.
  const ordered = [...[...groups.values()].flat().map(({ pull }) => pull), ...[...mergedGroups.values()].flat().map(({ row }) => row)].map(({ repo, number }) => ({ repo, number, key: `${repo}#${number}` }));
  // The one in the URL, or else the first listed.
  const selected = openedKey !== null ? { repo: `${owner}/${name}`, number: Number(number), key: openedKey } : ordered[0];
  const opened = selected && pulls.find(({ pull }) => selected.key === `${pull.repo}#${pull.number}`);
  const openedMerged = selected && merged.find(({ row }) => selected.key === `${row.repo}#${row.number}`);
  // For a pull request that isn't listed open, as it merged or closed: the machines with its
  // repository's reviews on, those this session may review on first. Its number is digits, as GitHub's are.
  const reviewsHere = opened === undefined && selected !== undefined && /^[1-9][0-9]{0,9}$/.test(String(selected.number)) ? machines.filter((machine) => machine.view.repos.some((repo) => repo.review && repo.repo === selected.repo)).toSorted((a, b) => Number(b.view.canReview ?? false) - Number(a.view.canReview ?? false)) : [];
  const [firstHere, ...otherHere] = reviewsHere;
  const move = (by: number) => {
    const next = selected && ordered[ordered.findIndex((each) => each.key === selected.key) + by];
    if (!next) return;
    const [nextOwner = "", nextName = ""] = next.repo.split("/");
    void navigate({ to: "/pulls/$owner/$name/$number", params: { owner: nextOwner, name: nextName, number: String(next.number) }, search: (previous: RootSearch) => previous, replace: true });
  };
  // With merged ones listed below, the open list's own words say it's the open ones that are none.
  const noneOpen = pulls.length === 0 ? "No open pull requests." : yours && scoped.length === 0 ? (mergedRows.length > 0 ? "None of the open ones are yours." : "None of them are yours.") : mergedRows.length > 0 ? "No open one matches." : "No pull request matches.";
  return (
    <>
      <ListKeys move={move} />
      <ListDetail
        name="pulls"
        home="/pulls"
        open={openedKey !== null}
        list={
          <>
            <ListHeader title="Pull requests" note={`${rows.length} open`}>
              {blocked === null ? <PullFilters filter={filter} onChange={setFilter} repos={repos} canTellYours={logins.size > 0} /> : null}
            </ListHeader>
            <nav aria-label="Pull requests" className="flex flex-col gap-3 px-2 pb-4">
              {machines.map(({ environmentId, label, view }) => (
                <Fragment key={environmentId}>
                  {view.problem ? <p className="px-2.5 text-warning text-xs">{named(label, view.problem)}</p> : null}
                  {view.autoPaused ? <p className="px-2.5 text-warning text-xs">{named(label, `${pausedAt((view.limits ?? DEFAULT_REVIEW_LIMITS).autoPerDay)} in the last day, so new pushes wait. Review still works on any pull request.`)}</p> : null}
                </Fragment>
              ))}
              {blocked !== null ? (
                <p className="px-2.5 text-muted-foreground">
                  {blocked.why}{" "}
                  {views.some((view) => view.canConfigure) ? (
                    <Link to={blocked.fix} search={(previous: RootSearch) => previous} className="text-foreground underline-offset-4 hover:underline">
                      {blocked.action}
                    </Link>
                  ) : null}
                </p>
              ) : (
                <>
                  {rows.length === 0 ? (
                    <p className="px-2.5 text-muted-foreground">{noneOpen}</p>
                  ) : (
                    [...groups].map(([repo, inRepo]) => (
                      <section key={repo}>
                        {/* With one repository every row is its, so it isn't named. */}
                        {repos.length > 1 ? <h2 className="truncate px-2.5 pb-1 text-muted-foreground text-xs">{repo}</h2> : null}
                        <ul className="flex flex-col gap-0.5">
                          {inRepo.map((each) => (
                            <PullRow key={each.pull.number} pull={each.pull} active={each === opened} />
                          ))}
                        </ul>
                      </section>
                    ))
                  )}
                  {[...mergedGroups].map(([repo, inRepo]) => (
                    <section key={`merged ${repo}`} aria-label={repos.length > 1 ? `Merged on ${repo}` : "Merged"}>
                      <h2 className="truncate px-2.5 pb-1 text-muted-foreground text-xs">{repos.length > 1 ? `Merged · ${repo}` : "Merged"}</h2>
                      <ul className="flex flex-col gap-0.5">
                        {inRepo.map((each) => (
                          <PullRow key={each.row.number} pull={mergedAsPull(each.row)} said={mergedSaid(each.row)} active={each === openedMerged} />
                        ))}
                      </ul>
                    </section>
                  ))}
                </>
              )}
            </nav>
          </>
        }
        detail={
          opened ? (
            <div className="min-h-0 flex-1 overflow-y-auto text-[13px]">
              <PullReview
                key={`${opened.pull.repo}#${opened.pull.number}`}
                pull={opened.pull}
                environmentId={opened.environmentId}
                view={opened.view}
                start={() => start(opened.environmentId, opened.pull.repo, opened.pull.number)}
                stop={() => stop(opened.environmentId, opened.pull.repo, opened.pull.number)}
              />
            </div>
          ) : selected !== undefined && firstHere !== undefined ? (
            <NotOpenPull
              key={selected.key}
              machines={[firstHere, ...otherHere]}
              repo={selected.repo}
              number={selected.number}
              row={openedMerged?.row}
              start={(environmentId) => start(environmentId, selected.repo, selected.number)}
              stop={(environmentId) => stop(environmentId, selected.repo, selected.number)}
            />
          ) : openedKey !== null ? (
            <Empty>
              <EmptyHeader>
                <EmptyTitle>This pull request isn't open</EmptyTitle>
                <EmptyDescription>It may have been merged or closed since.</EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : null
        }
      />
    </>
  );
}

// J and K, for as long as the list is on the page.
function ListKeys({ move }: { move: (by: number) => void }) {
  useKeys({ j: () => move(1), k: () => move(-1) });
  return null;
}
