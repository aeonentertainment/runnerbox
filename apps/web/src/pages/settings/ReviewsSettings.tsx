import { Waiting } from "../../components/Waiting.tsx";
import { REVIEW_AUTO_PER_DAY, type ReviewLimits, type ReviewsView, RPC_METHODS } from "@runnerbox/contracts";
import { Link } from "@tanstack/react-router";
import packageJson from "../../../package.json" with { type: "json" };
import { useRef, useState } from "react";
import { ReviewDailyLimitField } from "../../components/settings/ReviewDailyLimitField.tsx";
import { ReviewRulesSections } from "../../components/settings/ReviewRulesSections.tsx";
import { SettingsIntro } from "../../components/settings/SettingsIntro.tsx";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "../../components/settings/settingsLayout.tsx";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../components/ui/select.tsx";
import { Switch } from "../../components/ui/switch.tsx";
import { useActiveEnvironment } from "../../hooks/useEnvironment.ts";
import { useMay } from "../../hooks/useMay.ts";
import { useReviews } from "../../hooks/useReviews.ts";
import type { RootSearch } from "../../lib/search.ts";
import { releaseRepository } from "../../lib/serverUpdate.ts";

const link = "text-foreground underline-offset-4 hover:underline";
// A release links the guide it shipped with; a build from source has no such page to point at.
const REPOSITORY = releaseRepository(import.meta.env.RUNNERBOX_RELEASE_REPO);
const LOCAL_GUIDE = REPOSITORY !== null && packageJson.version !== "0.0.0" ? `https://github.com/${REPOSITORY}/blob/v${packageJson.version}/docs/local-models.md#reviews` : null;
const words = (cause: unknown) => (cause instanceof Error ? cause.message : "That didn't work.");

// Reviews: first the account and model that review, whether a local model's reviews are posted and
// how many Claude reviews start on their own a day, then the rules every reviewed repository shares. Which
// repositories are read, and whether their reviews are posted, is the Repositories page. The
// sign-in they read through is GitHub's page.
export function ReviewsSettings() {
  const { view, available, rulesAvailable, setModel, setAccount, setLocalPosting, setLimits, setRules } = useReviews();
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
  const canPickAccount = canConfigure && may(RPC_METHODS.reviewsSetAccount);
  const canSetPosting = canConfigure && may(RPC_METHODS.reviewsSetLocalPosting);
  // A server older than the choice sends no accounts, and reviews run on its Claude account.
  const chosen = view.account ?? null;
  const local = chosen?.driver === "local";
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
          {/* The first choice here: what reviews run on. */}
          {view.accounts !== undefined || (view.models !== undefined && view.model !== undefined) || limits !== undefined ? (
            <SettingsSection title="Reviewer">
              {view.accounts !== undefined ? (
                <SettingsRow
                  title="Reviews run on"
                  description={
                    chosen === null
                      ? "No account is picked, so reviews wait. Pick one."
                      : local
                        ? (
                            <>
                              A local model reads the change in parts, which takes minutes. It finds some real bugs and misses most, so its reviews never call a pull request safe to merge.{" "}
                              {LOCAL_GUIDE === null ? "The local models guide" : <a href={LOCAL_GUIDE} target="_blank" rel="noreferrer" className={link}>The local models guide</a>} says how it was measured.
                            </>
                          )
                        : "Your Claude account, one review at a time."
                  }
                  control={
                    <div className="flex flex-wrap justify-end gap-2">
                      <Select value={chosen?.id ?? ""} disabled={!canPickAccount} onValueChange={(value) => value && act(setAccount(value))}>
                        <SelectTrigger className="w-auto min-w-44 max-w-full" aria-label="Review account">
                          <SelectValue>{() => chosen?.label ?? "Pick an account"}</SelectValue>
                        </SelectTrigger>
                        <SelectPopup>
                          {view.accounts.map((each) => (
                            <SelectItem key={each.id} value={each.id}>
                              {each.label}
                            </SelectItem>
                          ))}
                        </SelectPopup>
                      </Select>
                      {chosen !== null && !local && view.models !== undefined && view.model !== undefined ? <ModelSelect view={view} disabled={!canPickModel} onPick={(value) => act(setModel(value))} /> : null}
                    </div>
                  }
                />
              ) : view.models !== undefined && view.model !== undefined ? (
                <SettingsRow title="Model" description="Reviews run on your Claude account, one at a time." control={<ModelSelect view={view} disabled={!canPickModel} onPick={(value) => act(setModel(value))} />} />
              ) : null}
              {local && view.localPosting !== undefined ? (
                <SettingsRow
                  title="Post to GitHub"
                  description="Off until you turn it on. Its comments and status then post where each repository's posting is on, and say a local model wrote them. Its status never passes, so a branch rule that requires it blocks every merge."
                  control={<Switch checked={view.localPosting} disabled={!canSetPosting} aria-label="Post a local model's reviews to GitHub" onCheckedChange={(post) => act(setLocalPosting(post))} />}
                />
              ) : null}
              {/* A local model's reviews cost nothing, so the day's limit doesn't apply to them. */}
              {limits !== undefined && !local ? <DailyLimitRow limits={limits} disabled={!canSetLimits} onSave={(next) => act(setLimits(next))} /> : null}
            </SettingsSection>
          ) : null}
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
        </>
      )}
    </SettingsPageContainer>
  );
}

// How many reviews start on their own a day, or none at all. Turned off, the number is kept for when
// it's turned on again. The switch shows only on a server that keeps it, which always sends
// `noDailyLimit`; an older one would drop it. A number typed and still on its way is the one kept
// when the limit is turned off. The switch shows what was last asked for while saves go, in order,
// and the server's answer once the newest settles, saved or refused.
function DailyLimitRow({ limits, disabled, onSave }: { limits: ReviewLimits; disabled: boolean; onSave: (limits: ReviewLimits) => Promise<void> }) {
  const typed = useRef<number | null>(null);
  const [asked, setAsked] = useState<boolean | null>(null);
  const saves = useRef<Promise<void>>(Promise.resolve());
  const newest = useRef(0);
  const limited = asked ?? limits.noDailyLimit !== true;
  const { noDailyLimit: _off, ...withLimit } = limits;
  const turn = (on: boolean) => {
    setAsked(on);
    const ticket = ++newest.current;
    const next = on ? { ...withLimit, noDailyLimit: false } : { ...limits, autoPerDay: typed.current ?? limits.autoPerDay, noDailyLimit: true };
    saves.current = saves.current.then(() => onSave(next)).finally(() => {
      if (newest.current === ticket) setAsked(null);
    });
  };
  const saveNumber = (autoPerDay: number) => {
    typed.current = autoPerDay;
    return onSave({ ...limits, autoPerDay }).finally(() => {
      if (typed.current === autoPerDay) typed.current = null;
    });
  };
  return (
    <SettingsRow
      title="Automatic reviews per day"
      description={
        limited
          ? `From ${REVIEW_AUTO_PER_DAY.minimum} to ${REVIEW_AUTO_PER_DAY.maximum}, across every reviewed repository, in any 24 hours. Reviews you start yourself don't count.`
          : "No limit. Reviews share the Claude plan's usage with everything else on that account, and pause when it runs out. On an API key, or with extra usage turned on, each one costs money."
      }
      control={
        <div className="flex items-center gap-3">
          {limited ? <ReviewDailyLimitField saved={limits.autoPerDay} disabled={disabled} onSave={saveNumber} /> : <span className="text-muted-foreground text-sm">No limit</span>}
          {limits.noDailyLimit === undefined ? null : (
            <Switch
              checked={limited}
              disabled={disabled}
              aria-label="Limit automatic reviews per day"
              onCheckedChange={turn}
            />
          )}
        </div>
      }
    />
  );
}

// The Claude model reviews run on, from the server's list.
function ModelSelect({ view, disabled, onPick }: { view: ReviewsView; disabled: boolean; onPick: (model: string) => void }) {
  return (
    <Select value={view.model} disabled={disabled} onValueChange={(value) => value && onPick(value)}>
      <SelectTrigger className="w-32" aria-label="Review model">
        <SelectValue>{() => view.models?.find((each) => each.id === view.model)?.label ?? view.model}</SelectValue>
      </SelectTrigger>
      <SelectPopup>
        {(view.models ?? []).map((each) => (
          <SelectItem key={each.id} value={each.id}>
            {each.label}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}
