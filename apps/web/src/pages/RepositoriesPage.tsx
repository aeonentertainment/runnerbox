import { Waiting } from "../components/Waiting.tsx";
import { useAtom, useAtomValue } from "@effect/atom-react";
import { Link, useParams } from "@tanstack/react-router";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { ChevronLeft } from "lucide-react";
import { useEffect, useState } from "react";
import { useStore } from "zustand";
import { PageBar } from "../components/PageBar.tsx";
import { PageBody } from "../components/PageBody.tsx";
import { RepoDetail } from "../components/repos/RepoDetail.tsx";
import { RepoFirstVisitAsk } from "../components/repos/RepoFirstVisitAsk.tsx";
import { RepoList } from "../components/repos/RepoList.tsx";
import { useActiveEnvironment } from "../hooks/useEnvironment.ts";
import { useRepoChanges } from "../hooks/useRepoChanges.ts";
import { useReviews } from "../hooks/useReviews.ts";
import { appInstallUrl } from "../lib/appInstallUrl.ts";
import { nextFirstVisit } from "../lib/reposFirstVisit.ts";
import type { RootSearch } from "../lib/search.ts";
import { cn } from "../lib/utils.ts";
import { runtime } from "../runtime.ts";
import { accountAtom } from "../state/github.ts";
import { relayGitHubAccessAtom } from "../state/relayGitHubAccess.ts";
import { reposFirstVisitAtom } from "../state/reposFirstVisit.ts";

const keep = (previous: RootSearch) => previous;
const link = "text-foreground underline underline-offset-4 hover:text-muted-foreground";

// The repositories reviews can read on the active machine, named in the bar when there are several: every
// one its GitHub App can see, with its review switch, and the one in the URL beside the list. With
// none picked, the first reviewed one shows on a wide page; on a phone the list and the repository
// are two screens. While no repository has review on, a session that may change that is asked
// which to review first, once per machine a session (reposFirstVisit).
export function RepositoriesPage() {
  const { view, available, posting, setRepo, setPost } = useReviews();
  const { environment } = useActiveEnvironment();
  const environmentId = environment?.environmentId ?? "";
  const several = useStore(runtime.store, (state) => state.environments.length > 1);
  const account = useAtomValue(accountAtom(environmentId));
  const relay = Option.getOrNull(AsyncResult.value(useAtomValue(relayGitHubAccessAtom(environmentId))));
  const { owner, name } = useParams({ strict: false });
  const picked = owner && name ? `${owner}/${name}` : null;
  const changes = useRepoChanges();
  // Opening another repository moves on from any refusal.
  const [openedAt, setOpenedAt] = useState(picked);
  if (openedAt !== picked) {
    setOpenedAt(picked);
    changes.clear();
  }
  const [asked, setAsked] = useAtom(reposFirstVisitAtom(environmentId));
  const firstVisit = nextFirstVisit(asked, view);
  useEffect(() => {
    if (firstVisit !== asked) setAsked(firstVisit);
  }, [firstVisit, asked, setAsked]);
  const bar = <PageBar title="Repositories">{several && environment ? <span className="truncate text-muted-foreground">{environment.label}</span> : null}</PageBar>;
  if (!available)
    return (
      <>
        {bar}
        <PageBody width="expanded">
          <p className="text-muted-foreground">This server is older than reviews. Update it from Settings, under About.</p>
        </PageBody>
      </>
    );
  if (view === null) {
    return (
      <>
        {bar}
        <Waiting />
      </>
    );
  }
  if (view.app === null)
    return (
      <>
        {bar}
        <PageBody width="expanded">
          <p className="text-muted-foreground">
            The server isn't signed in to GitHub.{" "}
            {view.canConfigure ? (
              <Link to="/settings/github" search={keep} className={link}>
                Sign in
              </Link>
            ) : null}
          </p>
        </PageBody>
      </>
    );
  if (view.repos.length === 0)
    return (
      <>
        {bar}
        <PageBody width="expanded">
          <p className="text-muted-foreground">
            {view.problem ?? `${view.app.name} isn't installed on a repository yet.`}{" "}
            <a href={appInstallUrl(view.app)} target="_blank" rel="noreferrer noopener" className={link}>
              Install on GitHub
            </a>
          </p>
        </PageBody>
      </>
    );
  const shown = view.repos.find(({ repo }) => repo === picked) ?? (picked === null ? (view.repos.find(({ review }) => review) ?? view.repos[0]) : undefined);
  const { app } = view;
  return (
    <>
      {bar}
      <div className="flex min-h-0 flex-1 text-[13px]">
        <div className={cn("min-h-0 w-full overflow-y-auto px-4 py-3 md:w-80 md:shrink-0", picked !== null && "max-md:hidden")}>
          <RepoList
            repos={view.repos}
            selected={shown ? { repo: shown.repo, wideOnly: picked === null } : null}
            canConfigure={view.canConfigure}
            pending={(repo) => changes.pending("review", repo)}
            refusal={(repo) => changes.refusal("review", repo, "list")}
            onReview={(repo, review) => changes.change("review", repo, "list", () => setRepo(repo, review))}
          />
          <p className="px-2 pt-5 text-muted-foreground text-xs">
            Not listed?{" "}
            <a href={appInstallUrl(app)} target="_blank" rel="noreferrer noopener" className={link}>
              Add it on GitHub
            </a>
          </p>
        </div>
        <div className={cn("min-h-0 min-w-0 flex-1 overflow-y-auto px-4 py-5 md:px-8", picked === null && "max-md:hidden")}>
          <Link to="/repos" search={keep} className="flex items-center gap-1 pb-4 text-muted-foreground md:hidden">
            <ChevronLeft className="size-4" />
            Repositories
          </Link>
          {view.problem ? <p className="pb-4 text-warning">{view.problem}</p> : null}
          {shown ? (
            <RepoDetail
              environmentId={environmentId}
              repo={shown}
              view={view}
              posting={posting}
              account={account}
              relay={relay}
              pending={{ review: changes.pending("review", shown.repo), post: changes.pending("post", shown.repo) }}
              refused={{ review: changes.refusal("review", shown.repo, "detail"), post: changes.refusal("post", shown.repo, "detail") }}
              onReview={(review) => changes.change("review", shown.repo, "detail", () => setRepo(shown.repo, review))}
              onPost={(post) => changes.change("post", shown.repo, "detail", () => setPost(shown.repo, post))}
            />
          ) : (
            <p className="text-muted-foreground">The App can't see {picked}.</p>
          )}
        </div>
      </div>
      {firstVisit === "ask" && view.canConfigure ? <RepoFirstVisitAsk environmentId={environmentId} repos={view.repos} app={app} onReview={(repo) => setRepo(repo, true)} onClose={() => setAsked("settled")} /> : null}
    </>
  );
}
