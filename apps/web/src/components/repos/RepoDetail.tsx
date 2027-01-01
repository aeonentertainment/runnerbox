import { DEFAULT_REVIEW_LIMITS, type RelayGitHubAccess, type ReviewRepo, type ReviewsView } from "@runnerbox/contracts";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import type { RootSearch } from "../../lib/search.ts";
import { SectionTitle } from "../runners/SectionTitle.tsx";
import { Switch } from "../ui/switch.tsx";
import { RepoLastReviews } from "./RepoLastReviews.tsx";
import { RepoLinks } from "./RepoLinks.tsx";

const keep = (previous: RootSearch) => previous;
const link = "text-foreground underline underline-offset-4 hover:text-muted-foreground";

// The organization-wide rules live in Settings, Reviews; this page only links to them.
const RulesLink = () => (
  <Link to="/settings/reviews" search={keep} className={link}>
    Rules
  </Link>
);

// A switch for a session that may change it, and the state in words for one that may not. A switch
// waiting on the server, `pending`, takes nothing more until it answers.
function Control({ checked, canConfigure, pending, label, onChange }: { checked: boolean; canConfigure: boolean; pending: boolean; label: string; onChange: (next: boolean) => void }) {
  return canConfigure ? <Switch checked={checked} disabled={pending} aria-busy={pending} onCheckedChange={onChange} aria-label={label} /> : <span className="text-muted-foreground text-xs">{checked ? "On" : "Off"}</span>;
}

// Who a posted review is under on this machine now, in the words Settings, Reviews used: the
// owner's GitHub name, or the App with a pass from the linked relay where the relay may check the
// machine's GitHub access. `relay` is unknown to a session that may not ask, so it says both.
function postedUnder(account: string | null, relay: RelayGitHubAccess | null) {
  const owner = account ? `${account}'s GitHub name` : "the owner's GitHub name";
  if (relay === null) return `under ${owner} or, with a pass from the linked relay, as the GitHub App`;
  return relay.relayUrl !== null && relay.allowed ? `as the GitHub App with a pass from the linked relay, or under ${owner} when it gives none` : `under ${owner}`;
}

function Row({ title, description, control }: { title: string; description?: ReactNode; control?: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-6 py-2">
      <div className="min-w-0">
        <div>{title}</div>
        {description ? <div className="text-muted-foreground text-xs">{description}</div> : null}
      </div>
      {control}
    </div>
  );
}

// One repository: whether it's reviewed and its reviews posted, and under whose name, the other
// repositories its reviewer also reads, the limits every review runs under, and the newest review
// of each of its open pull requests. `posting` is false on a server older than posting reviews.
// `pending` and `refused` are its switches' requests, from useRepoChanges.
export function RepoDetail({
  environmentId,
  repo,
  view,
  posting,
  account,
  relay,
  pending,
  refused,
  onReview,
  onPost,
}: {
  environmentId: string;
  repo: ReviewRepo;
  view: ReviewsView;
  posting: boolean;
  account: string | null;
  relay: RelayGitHubAccess | null;
  pending: { readonly review: boolean; readonly post: boolean };
  refused: { readonly review: string | null; readonly post: string | null };
  onReview: (review: boolean) => void;
  onPost: (post: boolean) => void;
}) {
  const { canConfigure, rules } = view;
  const limits = view.limits ?? DEFAULT_REVIEW_LIMITS;
  const open = view.pulls.filter((pull) => pull.repo === repo.repo).length;
  const model = view.models?.find((each) => each.id === view.model)?.label ?? view.model;
  const skipped = [rules && !rules.drafts ? "drafts" : null, "bots", "forks", ...(rules?.skipAuthors.length ? [`authors ${rules.skipAuthors.join(", ")}`] : [])].filter(Boolean).join(", ");
  const ignored = rules?.ignoreFiles.length ? ` · files under ${rules.ignoreFiles.join(", ")}` : "";
  return (
    <div className="flex max-w-3xl flex-col gap-8">
      <header className="flex items-start justify-between gap-6">
        <div className="min-w-0">
          <h2 className="truncate font-medium text-base">{repo.repo}</h2>
          <p className="text-muted-foreground">{repo.review ? (open === 1 ? "Reviewing. 1 open pull request." : `Reviewing. ${open} open pull requests.`) : "Not reviewed."}</p>
          {refused.review ? <p className="pt-1 text-destructive">{refused.review}</p> : null}
        </div>
        <Control checked={repo.review} canConfigure={canConfigure} pending={pending.review} label={`Review ${repo.repo}`} onChange={onReview} />
      </header>
      {repo.review ? (
        <section>
          <SectionTitle>On the pull request</SectionTitle>
          {posting ? (
            <Row
              title="Post the review"
              description={
                repo.post
                  ? `One comment, posted ${postedUnder(account, relay)}, ending with “Posted by RunnerBox”. The next review rewrites it.`
                  : `Off. Reviews stay in RunnerBox. On, each is posted ${postedUnder(account, relay)}, ending with “Posted by RunnerBox”.`
              }
              control={<Control checked={repo.post === true} canConfigure={canConfigure} pending={pending.post} label={`Post reviews on ${repo.repo}`} onChange={onPost} />}
            />
          ) : null}
          {posting && refused.post ? <p className="text-destructive">{refused.post}</p> : null}
          {rules ? (
            <Row
              title="Line comments and status check"
              description={rules.inline === rules.status ? `${rules.inline ? "On" : "Off"} for every repository.` : `Line comments ${rules.inline ? "on" : "off"}, status check ${rules.status ? "on" : "off"}, for every repository.`}
              control={<RulesLink />}
            />
          ) : null}
        </section>
      ) : null}
      {repo.review ? <RepoLinks key={repo.repo} environmentId={environmentId} repo={repo.repo} canConfigure={canConfigure} /> : null}
      <section>
        <SectionTitle note={<RulesLink />}>Limits</SectionTitle>
        <dl className="grid grid-cols-[7rem_minmax(0,1fr)] gap-x-4 gap-y-2">
          <dt className="text-muted-foreground">Automatic</dt>
          <dd>
            {limits.noDailyLimit === true ? "No daily limit" : <>{limits.autoPerDay === 1 ? "1 review" : `${limits.autoPerDay} reviews`} a day across every reviewed repository{view.autoPaused ? <span className="text-warning">, all started for today</span> : null}</>}
          </dd>
          <dt className="text-muted-foreground">Each review</dt>
          <dd>at most {limits.maxChangedLines.toLocaleString("en-US")} changed lines, one at a time</dd>
          <dt className="text-muted-foreground">Skipped</dt>
          <dd>
            {skipped}
            {ignored}
          </dd>
          {model ? (
            <>
              <dt className="text-muted-foreground">Model</dt>
              <dd>{model}</dd>
            </>
          ) : null}
        </dl>
      </section>
      <RepoLastReviews repo={repo.repo} pulls={view.pulls} />
    </div>
  );
}
