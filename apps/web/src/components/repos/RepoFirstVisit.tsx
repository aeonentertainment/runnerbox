import type { GitHubAppName, ReviewRepo } from "@runnerbox/contracts";
import { useState } from "react";
import { appInstallUrl } from "../../lib/appInstallUrl.ts";
import { repoGroups, repoName } from "../../lib/repoGroups.ts";
import { Button } from "../ui/button.tsx";
import { Checkbox } from "../ui/checkbox.tsx";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog.tsx";

const outside = { target: "_blank", rel: "noreferrer noopener" } as const;

// The first visit while no repository has review on: tick the repositories to review, then one
// button. Nothing is ticked for you, since the app only knows the pull requests of repositories
// already reviewed. `onReview` turns review on for each ticked one.
export function RepoFirstVisit({ repos, app, onReview, onClose }: { repos: ReadonlyArray<ReviewRepo>; app: GitHubAppName; onReview: (repos: ReadonlyArray<string>) => Promise<void>; onClose: () => void }) {
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const groups = repoGroups(repos);
  const toggle = (repo: string, on: boolean) => setTicked((previous) => (on ? new Set([...previous, repo]) : new Set([...previous].filter((each) => each !== repo))));
  const submit = () => {
    setPending(true);
    setError(null);
    onReview([...ticked]).then(onClose, (cause: unknown) => {
      setPending(false);
      setError(cause instanceof Error ? cause.message : "That didn't work.");
    });
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPopup className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Review pull requests</DialogTitle>
          <DialogDescription>Pick the repositories to review.</DialogDescription>
        </DialogHeader>
        <DialogPanel className="flex flex-col gap-3">
          {groups.map(({ owner, repos: inGroup }) => (
            <section key={owner} className="flex flex-col">
              {groups.length > 1 ? <h3 className="pb-1 text-muted-foreground text-xs">{owner}</h3> : null}
              {inGroup.map(({ repo }) => (
                <label key={repo} className="flex items-center gap-3 py-1.5">
                  <Checkbox checked={ticked.has(repo)} onCheckedChange={(on) => toggle(repo, on)} />
                  <span className="truncate">{groups.length > 1 ? repoName(repo) : repo}</span>
                </label>
              ))}
            </section>
          ))}
          <p className="text-muted-foreground text-xs">
            Not listed? The App can't see it yet.{" "}
            <a href={appInstallUrl(app)} {...outside} className="text-foreground underline underline-offset-4">
              Add it on GitHub
            </a>
          </p>
          {error ? <p className="text-destructive text-xs">{error}</p> : null}
        </DialogPanel>
        <DialogFooter variant="bare" className="items-center sm:justify-between">
          <span className="text-muted-foreground text-xs">Change any of it later.</span>
          <Button disabled={ticked.size === 0 || pending} onClick={submit}>
            {ticked.size === 1 ? "Review 1 repository" : `Review ${ticked.size} repositories`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
