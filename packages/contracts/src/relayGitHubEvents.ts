import * as Schema from "effect/Schema";
import { GitHubRepositoryName, GitHubUserToken, RelayRegisteredClaims } from "./relayGitHub.ts";

// GitHub App events through the relay. GitHub sends the App's webhooks to the relay; a linked
// environment subscribes, proving with its user token that it may see them; the relay forwards each
// event to the environments subscribed to it, as a JWT it signs, and keeps nothing from the event.

// What to subscribe to. Runner events cover an installation, and need its organization's admin.
// Pull request events cover named repositories, each needing push access. Access is checked only
// when subscribing or renewing, so events keep coming for up to 24 hours after a user loses it.
export const MAX_SUBSCRIBED_REPOSITORIES = 20;
export const GitHubSubscriptionTopic = Schema.Union([
  Schema.TaggedStruct("runners", { installationId: Schema.Int }),
  Schema.TaggedStruct("pullRequests", {
    repositories: Schema.Array(GitHubRepositoryName).check(Schema.isMinLength(1), Schema.isMaxLength(MAX_SUBSCRIBED_REPOSITORIES)),
  }),
]);
export type GitHubSubscriptionTopic = typeof GitHubSubscriptionTopic.Type;

// Signed by the environment's linked key, with `typ` RELAY_GITHUB_TYP.subscribe: issuer
// environmentAudience(environmentId), audience the relay's issuer, subject the environment, and a
// lifetime of at most 120 seconds. Each `jti` is used once. `cloudUserId` is the link's owner, a person's
// or an organization's ID, as LinkResponse gives it; the relay finds the link by that ID alone.
export const GitHubSubscribeProofPayload = Schema.Struct({
  ...RelayRegisteredClaims,
  cloudUserId: Schema.String,
  environmentId: Schema.String,
  topic: GitHubSubscriptionTopic,
});
export type GitHubSubscribeProofPayload = typeof GitHubSubscribeProofPayload.Type;

// POST /v1/github/subscriptions. Calling again renews: a subscription lasts 24 hours from its last
// call. Nothing unsubscribes; subscriptions expire, and unlinking deletes them.
export const GitHubSubscribeRequest = Schema.Struct({ proof: Schema.String, githubToken: GitHubUserToken });

export const GitHubSubscribeResponse = Schema.Union([
  Schema.TaggedStruct("runners", {
    installationId: Schema.Int,
    account: Schema.String,
    accountType: Schema.Literals(["Organization", "User"]),
    expiresAt: Schema.String,
  }),
  // Each repository is checked on its own, so one the user lost doesn't stop the rest renewing.
  Schema.TaggedStruct("pullRequests", {
    subscribed: Schema.Array(Schema.Struct({ repository: GitHubRepositoryName, expiresAt: Schema.String })),
    refused: Schema.Array(
      Schema.Struct({ repository: GitHubRepositoryName, reason: Schema.Literals(["repository_not_found", "no_push_access", "too_many_repositories"]) }),
    ),
  }),
]);
export type GitHubSubscribeResponse = typeof GitHubSubscribeResponse.Type;

// The `error` of a refused subscription, with its status:
//   400 subscribe_proof_invalid (also for an environment that isn't linked), replayed, invalid_request
//   401 github_token_invalid · 403 app_missing_permission, not_admin
//   404 installation_not_found, github_not_configured (a relay without the App's webhook secret)
//   409 too_many_installations · 429 rate_limited · 502 github_unavailable
export const GitHubSubscribeError = Schema.Literals([
  "subscribe_proof_invalid",
  "replayed",
  "invalid_request",
  "github_token_invalid",
  "app_missing_permission",
  "not_admin",
  "installation_not_found",
  "too_many_installations",
  "rate_limited",
  "github_unavailable",
  "github_not_configured",
]);
export type GitHubSubscribeError = typeof GitHubSubscribeError.Type;

// A `workflow_job` event, cut to what a runner pool needs.
export const GitHubJobEvent = Schema.TaggedStruct("workflowJob", {
  installationId: Schema.Int,
  // The login of the account that owns the repository.
  account: Schema.String,
  repository: Schema.String,
  private: Schema.Boolean,
  action: Schema.Literals(["queued", "in_progress", "completed"]),
  job: Schema.Struct({
    id: Schema.Int,
    runId: Schema.Int,
    labels: Schema.Array(Schema.String),
    runnerName: Schema.NullOr(Schema.String),
    createdAt: Schema.String,
    startedAt: Schema.NullOr(Schema.String),
    completedAt: Schema.NullOr(Schema.String),
  }),
});
export type GitHubJobEvent = typeof GitHubJobEvent.Type;

// A `pull_request` event, cut to what a reviewer needs to fetch the rest itself. No title, body or
// anything else the author wrote but their login.
export const GitHubPullRequestEvent = Schema.TaggedStruct("pullRequest", {
  installationId: Schema.Int,
  repository: Schema.String,
  private: Schema.Boolean,
  action: Schema.Literals(["opened", "reopened", "synchronize", "ready_for_review", "closed"]),
  number: Schema.Int,
  headSha: Schema.String,
  baseRef: Schema.String,
  draft: Schema.Boolean,
  author: Schema.String,
  // From another repository, so its code is the author's and not the base repository's.
  headIsFork: Schema.Boolean,
});
export type GitHubPullRequestEvent = typeof GitHubPullRequestEvent.Type;

export const GitHubEvent = Schema.Union([GitHubJobEvent, GitHubPullRequestEvent]);
export type GitHubEvent = typeof GitHubEvent.Type;

// Signed by the relay's key, the one the environment pinned when it linked, with `typ`
// RELAY_GITHUB_TYP.event: issuer the relay, audience environmentAudience(environmentId), subject
// the linked user, `jti` GitHub's delivery ID, and 60 seconds to live. The environment checks all
// of them and uses each `jti` once.
export const GitHubEventPayload = Schema.Struct({
  ...RelayRegisteredClaims,
  environmentId: Schema.String,
  event: GitHubEvent,
});
export type GitHubEventPayload = typeof GitHubEventPayload.Type;

// What the relay POSTs to {httpBaseUrl}/api/github/events. It doesn't retry or follow a redirect,
// and waits 5 seconds.
export const GitHubEventDelivery = Schema.Struct({ event: Schema.String });
