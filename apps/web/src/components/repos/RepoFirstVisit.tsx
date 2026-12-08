import type { GitHubAppName, RecentPulls, ReviewRepo } from "@runnerbox/contracts";
import { useState } from "react";
import { appInstallUrl } from "../../lib/appInstallUrl.ts";
import { firstVisitPick, notCountedWords, openedFigure, openedWords } from "../../lib/recentPulls.ts";
import { repoName } from "../../lib/repoGroups.ts";
import { Button } from "../ui/button.tsx";
import { Checkbox } from "../ui/checkbox.tsx";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog.tsx";

const outside = { target: "_blank", rel: "noreferrer noopener" } as const;

type Outcome = { readonly on: ReadonlyArray<string>; readonly refused: ReadonlyArray<{ readonly repo: string; readonly why: string }> };

const words = (cause: unknown) => (cause instanceof Error ? cause.message : "That didn't work.");
const listed = (repos: ReadonlyArray<string>) => repos.join(", ");

// The first visit while no repository has review on: tick the repositories to review, then one
// button. The rows and ticks come from `answer`, the server's count of recent pull requests, once as
// it opens (lib/recentPulls); nothing is turned on until the button. `onReview` turns review on for
// one; each ticked one is tried in turn, and when any is refused the dialog stays to say which were
// turned on and why the rest weren't.
export function RepoFirstVisit({ repos, answer, app, onReview, onClose }: { repos: ReadonlyArray<ReviewRepo>; answer: RecentPulls | null; app: GitHubAppName; onReview: (repo: string) => Promise<void>; onClose: () => void }) {
  const [pick] = useState(() => firstVisitPick(repos, answer));
  const [ticked, setTicked] = useState<ReadonlySet<string>>(pick.ticked);
  const [pending, setPending] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const { groups } = pick;
  const uncounted = notCountedWords(pick);
  const toggle = (repo: string, on: boolean) => setTicked((previous) => (on ? new Set([...previous, repo]) : new Set([...previous].filter((each) => each !== repo))));
  const submit = async () => {
    setPending(true);
    const on: string[] = [];
    const refused: { repo: string; why: string }[] = [];
    for (const repo of ticked) {
      await onReview(repo).then(
        () => on.push(repo),
        (cause: unknown) => refused.push({ repo, why: words(cause) }),
      );
    }
    setPending(false);
    if (refused.length === 0) onClose();
    else setOutcome({ on, refused });
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPopup className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Review pull requests</DialogTitle>
          <DialogDescription>{outcome ? "Not every repository was turned on." : "Pick the repositories to review."}</DialogDescription>
        </DialogHeader>
        {outcome ? (
          <>
            <DialogPanel className="flex flex-col gap-2">
              {outcome.on.length > 0 ? <p>Turned on: {listed(outcome.on)}.</p> : null}
              {outcome.refused.map(({ repo, why }) => (
                <p key={repo} className="text-destructive">
                  {repo} wasn't turned on. {why}
                </p>
              ))}
            </DialogPanel>
            <DialogFooter variant="bare">
              <Button onClick={onClose}>Done</Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogPanel className="flex flex-col gap-3">
              {pick.counted ? <p className="-mb-2 text-right text-muted-foreground text-xs">PRs opened in 30 days</p> : null}
              {groups.map(({ owner, rows }) => (
                <section key={owner} className="flex flex-col">
                  {groups.length > 1 ? <h3 className="pb-1 text-muted-foreground text-xs">{owner}</h3> : null}
                  {rows.map(({ repo, opened }) => (
                    <label key={repo} className="flex items-center gap-3 py-1.5">
                      <Checkbox
                        checked={ticked.has(repo)}
                        disabled={pending}
                        onCheckedChange={(on) => toggle(repo, on)}
                        aria-label={[repo, openedWords(opened)].filter((part) => part !== null).join(", ")}
                      />
                      <span className="min-w-0 flex-1 truncate" aria-hidden>
                        {groups.length > 1 ? repoName(repo) : repo}
                      </span>
                      <span className="shrink-0 text-muted-foreground text-xs tabular-nums" aria-hidden>
                        {openedFigure(opened)}
                      </span>
                    </label>
                  ))}
                </section>
              ))}
              {uncounted ? <p className="text-muted-foreground text-xs">{uncounted}</p> : null}
              <p className="text-muted-foreground text-xs">
                Not listed? The App can't see it yet.{" "}
                <a href={appInstallUrl(app)} {...outside} className="text-foreground underline underline-offset-4">
                  Add it on GitHub
                </a>
              </p>
            </DialogPanel>
            <DialogFooter variant="bare" className="items-center sm:justify-between">
              <span className="text-muted-foreground text-xs">Change any of it later.</span>
              <Button disabled={ticked.size === 0 || pending} onClick={() => void submit()}>
                {ticked.size === 1 ? "Review 1 repository" : `Review ${ticked.size} repositories`}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogPopup>
    </Dialog>
  );
}
