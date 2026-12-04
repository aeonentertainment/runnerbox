import { GitHubPassProofPayload, GitHubPassRequest, RELAY_GITHUB_TYP } from "@runnerbox/contracts";
import * as Schema from "effect/Schema";
import { pushAccess } from "./githubAccess.ts";
import { githubApi } from "./githubApi.ts";
import { installationToken } from "./githubAppToken.ts";
import type { GitHubAppConfig } from "./githubConfig.ts";
import { json, Refusal } from "./http.ts";
import { linkedProof } from "./linkedProof.ts";
import type { RelayStore } from "./store.ts";

// Bot passes: a linked environment asks for an installation token for one repository, so its
// server posts as the App. The user's GitHub token proves push access at GitHub in this request and
// is dropped; the relay keeps neither token, and logs neither.

type Deps = { github: GitHubAppConfig | undefined; store: RelayStore; issuer: string; now: () => number; fetch: typeof fetch };

// A server keeps a pass until shortly before it expires, so normal use is one an hour per repository.
export const PASSES_PER_OWNER_PER_MINUTE = 30;
export const PASSES_PER_REPOSITORY_PER_MINUTE = 10;

const decodeRequest = Schema.decodeUnknownSync(GitHubPassRequest);

export function githubPassRoutes(deps: Deps): Record<string, (request: Request) => Promise<Response>> {
  const { store, issuer, now } = deps;
  const github = githubApi(deps.fetch);

  return {
    "POST /v1/github/pass": async (request) => {
      const app = deps.github?.app;
      if (!app) throw new Refusal(404, "github_not_configured");
      const { proof, githubToken } = decodeRequest(await request.json().catch(() => null));
      const claimed = await linkedProof({ store, issuer, now }, { proof, typ: RELAY_GITHUB_TYP.pass, schema: GitHubPassProofPayload, name: "pass" });
      // Before any GitHub call, so one owner can't make the relay ask GitHub without bound. Per owner,
      // not per member: the proof names only the owner, and an organization's machines share it.
      if (!(await store.countWithin(`github-pass-owner:${claimed.cloudUserId}`, 60_000, PASSES_PER_OWNER_PER_MINUTE))) throw new Refusal(429, "rate_limited");
      // Push, not read: on a public repository with the App installed, anyone can read.
      const access = await pushAccess(github, githubToken, claimed.repository);
      if ("refused" in access) throw access.refused === "no_push_access" ? new Refusal(403, "no_push_access") : new Refusal(404, "repository_not_found");
      if (access.readOnly) throw new Refusal(403, "repository_archived");
      // Only once push is proven, and by GitHub's ID, so requests that fail the check can't use up
      // a repository's passes for the people who can push to it.
      if (!(await store.countWithin(`github-pass-repository:${access.id}`, 60_000, PASSES_PER_REPOSITORY_PER_MINUTE))) throw new Refusal(429, "rate_limited");
      const minted = await installationToken(github, app, access, now());
      return json({ repository: access.fullName, token: minted.token, expiresAt: minted.expiresAt });
    },
  };
}
