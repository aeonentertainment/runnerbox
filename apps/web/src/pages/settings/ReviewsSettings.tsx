import { RPC_METHODS } from "@runnerbox/contracts";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { ReviewRulesSections } from "../../components/settings/ReviewRulesSections.tsx";
import { SettingsIntro } from "../../components/settings/SettingsIntro.tsx";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "../../components/settings/settingsLayout.tsx";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../components/ui/select.tsx";
import { useActiveEnvironment } from "../../hooks/useEnvironment.ts";
import { useMay } from "../../hooks/useMay.ts";
import { useReviews } from "../../hooks/useReviews.ts";
import type { RootSearch } from "../../lib/search.ts";

const link = "text-foreground underline-offset-4 hover:underline";
const words = (cause: unknown) => (cause instanceof Error ? cause.message : "That didn't work.");

// Reviews: the rules every reviewed repository shares, and the model that reviews. Which repositories
// are read, and whether their reviews are posted, is Code Review's Repositories page. The sign-in
// they read through is GitHub's page.
export function ReviewsSettings() {
  const { view, available, rulesAvailable, setModel, setRules } = useReviews();
  const { environment } = useActiveEnvironment();
  const may = useMay(environment?.environmentId ?? "");
  const [error, setError] = useState<string | null>(null);
  if (!available) return <SettingsPageContainer><SettingsIntro>This server is older than reviews. Update it under About.</SettingsIntro></SettingsPageContainer>;
  if (view === null) return null;
  const act = (work: Promise<void>) => {
    setError(null);
    work.catch((cause: unknown) => setError(words(cause)));
  };
  const { app, canConfigure } = view;
  // The model takes more than the other review settings, and a session's own scopes say whether it holds that.
  const canPickModel = canConfigure && may(RPC_METHODS.reviewsSetModel);
  return (
    <SettingsPageContainer>
      <SettingsIntro>
        Runnerbox reads the open pull requests on the repositories you turn on under Code Review, through the server's sign-in to GitHub. A pull request opened after that is reviewed on its own, and again on every push once it's quiet for a minute, unless the rules below skip it. Bots' and forks' are left for you to ask. Findings show under Pull requests, and on the pull request itself where you turn that on for a repository.
      </SettingsIntro>
      {app === null ? (
        <SettingsIntro>
          The server isn't signed in to GitHub. Sign in under{" "}
          <Link to="/settings/github" search={(previous: RootSearch) => previous} className={link}>
            Settings, GitHub
          </Link>
          .
        </SettingsIntro>
      ) : (
        <>
          <SettingsSection title="Repositories">
            <SettingsRow
              title={`${view.repos.filter(({ review }) => review).length} of ${view.repos.length} reviewed`}
              description="Each repository's review and posting switches are under Code Review."
              control={
                <Link to="/repos" search={(previous: RootSearch) => previous} className={link}>
                  Repositories
                </Link>
              }
            />
            {error ? <p className="px-3 py-3 text-destructive text-xs sm:px-4">{error}</p> : null}
          </SettingsSection>
          {rulesAvailable && view.rules !== undefined ? <ReviewRulesSections rules={view.rules} disabled={!canConfigure} onChange={(next) => act(setRules(next))} /> : null}
          {view.models !== undefined && view.model !== undefined ? (
            <SettingsSection title="Reviewer">
              <SettingsRow
                title="Model"
                description={`Reviews run on your Claude account, one at a time, and at most ${view.limits?.autoPerDay ?? 40} a day start on their own.`}
                control={
                  <Select value={view.model} disabled={!canPickModel} onValueChange={(value) => value && act(setModel(value))}>
                    <SelectTrigger className="w-32" aria-label="Review model">
                      <SelectValue>{() => view.models?.find((each) => each.id === view.model)?.label ?? view.model}</SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      {view.models.map((each) => (
                        <SelectItem key={each.id} value={each.id}>
                          {each.label}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                }
              />
            </SettingsSection>
          ) : null}
        </>
      )}
    </SettingsPageContainer>
  );
}
