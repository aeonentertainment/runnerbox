import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import { GITHUB_API } from "runnerbox/src/github/github-client.ts";
import { reportEnvPath } from "../github/reportToken.ts";
import { appFromEnv, type GitHubAppConfig } from "../github/appConfig.ts";
import type { Registries } from "../reviews/packages/registry.ts";

export type QueueTiming = {
  // Between polls while someone watches, and while the token's budget is short.
  readonly pollMs: number;
  readonly slowMs: number;
  // The longest wait between tries after errors.
  readonly maxBackoffMs: number;
  // How long polling goes on after the last watcher leaves, and how often an idle poller looks again.
  readonly idleMs: number;
  readonly checkMs: number;
  // How long a repository goes without a bot pass after none came (reviews/PostingCredential.ts).
  readonly askRelayAgainMs?: number;
  // How often the history sync looks for a repository to read, and how old a read may get (history/HistorySync.ts).
  readonly historyCheckMs?: number;
  readonly historyEveryMs?: number;
  // How long a pass may spend asking GitHub who can write, all told (reviews/ReviewReplies.ts).
  readonly askWritersMs?: number;
  // How long an answer's turn may take before it's given up (reviews/ReviewRuns.ts answerTurn).
  readonly answerTurnMs?: number;
};

// Where the queue poll reads its token and sends its requests, and its pace. `serve` always uses
// GitHub's API host and the report timer's file. Only tests build it any other way.
// `gitBase` is where a review fetches code from, `registries` where it fetches a package's archive,
// and `loginBase` where the server signs in. Only tests set them; `serve` uses GitHub's and the
// public registries. `app` is the GitHub App it signs in through; a test without one has no sign-in.
export class QueueConfig extends Context.Service<QueueConfig, { readonly apiBase: string; readonly reportEnvPath: string; readonly timing: QueueTiming; readonly gitBase?: string; readonly registries?: Registries; readonly loginBase?: string; readonly app?: GitHubAppConfig }>()(
  "runnerbox/server/QueueConfig",
) {}

export const layer = Layer.sync(QueueConfig, () =>
  QueueConfig.of({
    apiBase: GITHUB_API,
    reportEnvPath: reportEnvPath(),
    app: appFromEnv(process.env),
    timing: { pollMs: 20_000, slowMs: 120_000, maxBackoffMs: 300_000, idleMs: 60_000, checkMs: 1_000 },
  }),
);

export const layerTest = (config: QueueConfig["Service"]) => Layer.succeed(QueueConfig, QueueConfig.of(config));
