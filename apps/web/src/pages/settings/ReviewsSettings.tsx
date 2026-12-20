import { Waiting } from "../../components/Waiting.tsx";
import { REVIEW_AUTO_PER_DAY, RPC_METHODS } from "@runnerbox/contracts";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { ReviewDailyLimitField } from "../../components/settings/ReviewDailyLimitField.tsx";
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

// Reviews: the rules every reviewed repository shares, the model that reviews, and how many start on
// their own a day across them all. Which repositories are read, and whether their reviews are
// posted, is the Repositories page. The sign-in they read through is GitHub's page.
export function ReviewsSettings() {
  const { view, available, rulesAvailable, setModel, setLimits, setRules } = useReviews();
  const { environment } = useActiveEnvironment();
  const may = useMay(environment?.environmentId ?? "");
  const [error, setError] = useState<string | null>(null);
  if (!available) return <SettingsPageContainer><SettingsIntro>This server is older than reviews. Update it under About.</SettingsIntro></SettingsPageContainer>;
  if (view === null) return <Waiting />;
  // Settles once the change is saved or its refusal is shown.
  const act = (work: Promise<void>) => {
    setError(null);
    return work.catch((cause: unknown) => setError(words(cause)));
  };
  const { app, canConfigure, limits } = view;
  // The model and the limits take more than the other review settings, and a session's own scopes say whether it holds that.
  const canPickModel = canConfigure && may(RPC_METHODS.reviewsSetModel);
  const canSetLimits = canConfigure && may(RPC_METHODS.reviewsSetLimits);
  return (
    <SettingsPageContainer>
      <SettingsIntro>
        A new pull request is reviewed on its own, and again after each push, on the repositories you turn on. Bots' and forks' wait until you ask. Findings show under Pull requests, and on GitHub where you turn that on.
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
              description="Each repository's review and posting switches are under Repositories."
              control={
                <Link to="/repos" search={(previous: RootSearch) => previous} className={link}>
                  Repositories
                </Link>
              }
            />
            {error ? <p className="px-3 py-3 text-destructive text-xs sm:px-4">{error}</p> : null}
          </SettingsSection>
          {rulesAvailable && view.rules !== undefined ? <ReviewRulesSections rules={view.rules} disabled={!canConfigure} onChange={(next) => act(setRules(next))} /> : null}
          {(view.models !== undefined && view.model !== undefined) || limits !== undefined ? (
            <SettingsSection title="Reviewer">
              {view.models !== undefined && view.model !== undefined ? (
                <SettingsRow
                  title="Model"
                  description="Reviews run on your Claude account, one at a time."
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
              ) : null}
              {limits !== undefined ? (
                <SettingsRow
                  title="Automatic reviews per day"
                  description={`From ${REVIEW_AUTO_PER_DAY.minimum} to ${REVIEW_AUTO_PER_DAY.maximum}, across every reviewed repository, in any 24 hours. Reviews you start yourself don't count.`}
                  control={
                    <ReviewDailyLimitField saved={limits.autoPerDay} disabled={!canSetLimits} onSave={(autoPerDay) => act(setLimits({ ...limits, autoPerDay }))} />
                  }
                />
              ) : null}
            </SettingsSection>
          ) : null}
        </>
      )}
    </SettingsPageContainer>
  );
}
