import { Link, useParams } from "@tanstack/react-router";
import { ChevronLeft } from "lucide-react";
import { useState } from "react";
import { PageBar } from "../components/PageBar.tsx";
import { PageBody } from "../components/PageBody.tsx";
import { RepoDetail } from "../components/repos/RepoDetail.tsx";
import { RepoFirstVisit } from "../components/repos/RepoFirstVisit.tsx";
import { RepoList } from "../components/repos/RepoList.tsx";
import { useReviews } from "../hooks/useReviews.ts";
import { appInstallUrl } from "../lib/appInstallUrl.ts";
import type { RootSearch } from "../lib/search.ts";
import { cn } from "../lib/utils.ts";

const keep = (previous: RootSearch) => previous;
const link = "text-foreground underline underline-offset-4 hover:text-muted-foreground";
const words = (cause: unknown) => (cause instanceof Error ? cause.message : "That didn't work.");

// Code Review's repositories on the active machine: every one its GitHub App can see, with its
// review switch, and the one in the URL beside the list. With none picked, the first reviewed one
// shows on a wide page; on a phone the list and the repository are two screens. While no
// repository has review on, a session that may change that is asked which to review first.
export function RepositoriesPage() {
  const { view, available, posting, setRepo, setPost } = useReviews();
  const { owner, name } = useParams({ strict: false });
  const [error, setError] = useState<string | null>(null);
  // Decided once, from the first view the page gets, so turning the last repository off later doesn't ask again.
  const [firstVisit, setFirstVisit] = useState<boolean | null>(null);
  if (view !== null && firstVisit === null) setFirstVisit(view.app !== null && view.canConfigure && view.repos.length > 0 && !view.repos.some(({ review }) => review));
  const bar = <PageBar title="Repositories" />;
  if (!available)
    return (
      <>
        {bar}
        <PageBody width="expanded">
          <p className="text-muted-foreground">This server is older than reviews. Update it from Settings, under About.</p>
        </PageBody>
      </>
    );
  if (view === null) return bar;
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
  const act = (work: Promise<void>) => {
    setError(null);
    return work.catch((cause: unknown) => setError(words(cause)));
  };
  const picked = owner && name ? `${owner}/${name}` : null;
  const shown = view.repos.find(({ repo }) => repo === picked) ?? (picked === null ? (view.repos.find(({ review }) => review) ?? view.repos[0]) : undefined);
  const { app } = view;
  return (
    <>
      {bar}
      <div className="flex min-h-0 flex-1 text-[13px]">
        <div className={cn("min-h-0 w-full overflow-y-auto px-4 py-5 md:w-80 md:shrink-0 md:border-r", picked !== null && "max-md:hidden")}>
          <RepoList repos={view.repos} selected={shown?.repo ?? null} canConfigure={view.canConfigure} onReview={(repo, review) => void act(setRepo(repo, review))} />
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
          {error ? <p className="pb-4 text-destructive">{error}</p> : null}
          {shown ? (
            <RepoDetail repo={shown} view={view} posting={posting} onReview={(review) => void act(setRepo(shown.repo, review))} onPost={(post) => void act(setPost(shown.repo, post))} />
          ) : (
            <p className="text-muted-foreground">The App can't see {picked}.</p>
          )}
        </div>
      </div>
      {firstVisit ? (
        <RepoFirstVisit
          repos={view.repos}
          app={app}
          onReview={async (repos) => {
            for (const repo of repos) await setRepo(repo, true);
          }}
          onClose={() => setFirstVisit(false)}
        />
      ) : null}
    </>
  );
}
