import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { githubRequest } from "../github/githubRequest.ts";
import { QueueConfig } from "../runners/QueueConfig.ts";
import type { CommitStatus } from "./pullStatus.ts";

// The `RunnerBox review` status on pull request heads, which a branch rule can require. Both a
// review and the pass that decides what to review set it here, so this server's last word on each
// commit is in one place and the once-a-minute pass asks GitHub only when that word changes.

export const STATUS_CONTEXT = "RunnerBox review";
// Commits whose last status is remembered. Past this the oldest are forgotten, which costs at most a repeat.
const REMEMBERED = 5000;

export class ReviewStatus extends Context.Service<
  ReviewStatus,
  {
    // Sets the status on the commit, and says whether GitHub took it. The same status this server
    // already set, or GitHub already refused, isn't asked again.
    readonly set: (repo: string, sha: string, token: string, status: CommitStatus) => Effect.Effect<boolean>;
  }
>()("runnerbox/server/reviews/ReviewStatus") {}

const make = Effect.gen(function* () {
  const { apiBase } = yield* QueueConfig;
  const last = new Map<string, { readonly said: string; readonly took: boolean }>();

  const set = (repo: string, sha: string, token: string, status: CommitStatus) =>
    Effect.gen(function* () {
      const key = `${repo}@${sha}`;
      const said = JSON.stringify(status);
      const known = last.get(key);
      if (known?.said === said) return known.took;
      const reply = yield* Effect.promise(() =>
        githubRequest(apiBase, "POST", `repos/${repo}/statuses/${sha}`, token, { state: status.state, context: STATUS_CONTEXT, description: status.description.slice(0, 140), ...(status.url === undefined ? {} : { target_url: status.url }) }),
      );
      const took = reply.kind === "ok";
      // GitHub not answering, or failing on its side, is asked again; a refusal, such as an App
      // without Commit statuses write, would only be refused again.
      last.delete(key);
      if (reply.kind !== "error" || (reply.status !== null && reply.status < 500)) {
        last.set(key, { said, took });
        if (last.size > REMEMBERED) last.delete(last.keys().next().value ?? key);
      }
      return took;
    });

  return ReviewStatus.of({ set });
});

export const layer = Layer.effect(ReviewStatus, make);
