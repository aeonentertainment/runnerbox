import * as Schema from "effect/Schema";
import { GitHubRepositoryName, GitHubUserToken, RelayRegisteredClaims } from "./relayGitHub.ts";

// A bot pass: a GitHub installation token for one repository, so a server posts reviews and
// statuses as the App rather than as its owner. The relay holds the App's private key; a linked
// environment asks for a pass, proving with its user token that the user can push to the repository.

// Signed by the environment's linked key, with `typ` RELAY_GITHUB_TYP.pass: issuer
// environmentAudience(environmentId), audience the relay's issuer, subject the environment, and a
// lifetime of at most 120 seconds. Each `jti` is used once. `cloudUserId` is the link's owner, a person's
// or an organization's ID, as LinkResponse gives it; the relay finds the link by that ID alone.
export const GitHubPassProofPayload = Schema.Struct({
  ...RelayRegisteredClaims,
  cloudUserId: Schema.String,
  environmentId: Schema.String,
  repository: GitHubRepositoryName,
});
export type GitHubPassProofPayload = typeof GitHubPassProofPayload.Type;

// POST /v1/github/pass.
export const GitHubPassRequest = Schema.Struct({ proof: Schema.String, githubToken: GitHubUserToken });

// The installation token, good for this repository alone with pull requests and commit statuses
// write, until `expiresAt` (about an hour). Ask again a few minutes before then.
export const GitHubPassResponse = Schema.Struct({
  // As GitHub spells it, which may differ in case from what was asked.
  repository: GitHubRepositoryName,
  token: Schema.String,
  expiresAt: Schema.String,
});
export type GitHubPassResponse = typeof GitHubPassResponse.Type;

// The `error` of a refused pass, with its status:
//   400 pass_proof_invalid (also for an environment that isn't linked), replayed, invalid_request
//   401 github_token_invalid · 403 no_push_access, repository_archived (archived or disabled), app_missing_permission
//   404 repository_not_found, not_installed, github_not_configured (a relay without the App's key)
//   429 rate_limited · 500 app_key_invalid (GitHub refused the relay's own App key) · 502 github_unavailable
export const GitHubPassError = Schema.Literals([
  "app_key_invalid",
  "pass_proof_invalid",
  "replayed",
  "invalid_request",
  "github_token_invalid",
  "no_push_access",
  "repository_archived",
  "app_missing_permission",
  "repository_not_found",
  "not_installed",
  "github_not_configured",
  "rate_limited",
  "github_unavailable",
]);
export type GitHubPassError = typeof GitHubPassError.Type;
