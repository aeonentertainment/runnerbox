import { ALL_SCOPES, type AuthScope, RPC_METHODS, type RpcMethod } from "@runnerbox/contracts";
import { sessionMay } from "./sessionMay.ts";

// What the composer and settings may offer on a server, to a session. `methods` is what the server says it answers, or null
// when it's older than being asked, which also means older than everything listed here. References
// travel inside a question rather than as a method, and every server that answers has them.
export type Capabilities = {
  // `threads.subscribe` and `threads.startTurn`: the agent's threads, read and asked in.
  readonly threads: boolean;
  readonly models: boolean;
  readonly attachments: boolean;
  readonly references: boolean;
  readonly queue: boolean;
  readonly deleteThread: boolean;
  // `providers.list` and `providers.save`, which carry drivers this app may not know.
  readonly providers: boolean;
  // `history.jobResources`: a job's steps, memory and CPU.
  readonly jobResources: boolean;
  // `runners.subscribeQueue`: the jobs GitHub has queued for this machine's runners.
  readonly waitingJobs: boolean;
  // `server.update`: the server updates itself, so the app offers Update instead of a command.
  readonly serverUpdate: boolean;
  // `history.kindUsage` and `history.jobTrends`: Speed and cost's questions.
  readonly speed: boolean;
  // `server.checkRelease`: the server can say whether a release is signed before Update is offered.
  readonly checkRelease: boolean;
  // `runners.restartStatus` and `runners.restartWhenIdle`: About can restart an install's runners.
  readonly restartRunners: boolean;
  // `reviews.status`: the Pull requests page and its settings.
  readonly reviews: boolean;
  // `reviews.start` and `reviews.read`: the server reviews a pull request and keeps what it found.
  readonly reviewRuns: boolean;
  // `github.status` and `github.signIn`: the server signs in to GitHub through the shared App.
  readonly github: boolean;
  // `moveCi.status`: where each repository's jobs pick their runner, and the patch that moves them.
  readonly moveCi: boolean;
  // `moveCi.setRunner`: the switch that sets a repository's runner variable.
  readonly moveCiSwitch: boolean;
  // `history.whereRan`: the runs bar beside each repository in Where CI runs.
  readonly whereRan: boolean;
  // `moveCi.subscribe`: the server pushes Move CI's view when it changes, rather than being asked.
  readonly moveCiPush: boolean;
  // `reviews.subscribe`: the server pushes the reviews view when it changes, rather than being asked.
  readonly reviewsPush: boolean;
  // `github.subscribe`: the server pushes its GitHub sign-in status when it changes, rather than being asked.
  readonly githubPush: boolean;
  // `threads.createChat`: a chat on no subject, which opens from any page.
  readonly chat: boolean;
  // `github.botStatus` and `github.botSetup`: the server can have a review bot of its own.
  readonly reviewBot: boolean;
  // `reviews.setPost`: a finished review is posted on its pull request, where the owner turned that on.
  readonly reviewPosting: boolean;
  // `reviews.setRules`: the owner's rules for which pull requests are reviewed and what's reported.
  readonly reviewRules: boolean;
  // `reviews.insights`: what finished reviews found, for Review results.
  readonly reviewInsights: boolean;
  // `history.jobLog`: a job's log, read from GitHub on request.
  readonly jobLog: boolean;
  // `history.jobFailure`: what a failing test in a job's log expected and got.
  readonly jobFailure: boolean;
  // `reviews.diff`: the diff a review read, for a session that may ask about the code.
  readonly reviewDiff: boolean;
  // `reviews.memory`: each repository's rules for its reviewer.
  readonly reviewMemory: boolean;
  // `reviews.links`: the other repositories a repository's reviewer also reads. Changing them goes
  // by the reviews view's `canConfigure`, as its switches do.
  readonly reviewLinks: boolean;
  // Changing a rule's words in place, which "Not a problem" keeps a reason with.
  readonly reviewReword: boolean;
  // `history.rerunJob`: running a job again on GitHub.
  readonly rerun: boolean;
  // `alerts.status`: the owner's alert rules and what they fired.
  readonly alerts: boolean;
  // `history.flakyTests`: tests that failed and then passed when retried.
  readonly flakyTests: boolean;
  // `history.subscribeSync`: the server reads job history from GitHub itself, and says so.
  readonly historySync: boolean;
  // `history.ciSummary`: one repository's CI over a range, by `runnerbox report`'s rules.
  readonly ciSummary: boolean;
  // `runners.setupCheck`: whether the machine is ready to host runnerbox's VM, and what fixes it. Owner only.
  readonly machineSetup: boolean;
};

export const NO_CAPABILITIES: Capabilities = { threads: false, models: false, attachments: false, references: false, queue: false, deleteThread: false, providers: false, jobResources: false, waitingJobs: false, serverUpdate: false, speed: false, checkRelease: false, restartRunners: false, reviews: false, reviewRuns: false, github: false, moveCi: false, moveCiSwitch: false, whereRan: false, moveCiPush: false, reviewsPush: false, githubPush: false, chat: false, reviewBot: false, reviewPosting: false, reviewRules: false, reviewInsights: false, jobLog: false, jobFailure: false, reviewDiff: false, reviewMemory: false, reviewLinks: false, reviewReword: false, rerun: false, alerts: false, flakyTests: false, machineSetup: false, historySync: false, ciSummary: false };

// A control is offered when the server answers its method and the session may call it, so a
// read-only session sees none it would only be refused. `scopes` left out asks what the server
// offers a session allowed everything. Some flags go by the server alone: GitHub's, the review
// bot's and the reviews' views carry the server's own `canConfigure` and show their settings
// read-only, `providers` picks which API to read, and the server's update and restart controls
// show a session that can't use them why (useUpdateAccess).
export function capabilitiesOf(methods: ReadonlyArray<string> | null, scopes: ReadonlyArray<AuthScope> = ALL_SCOPES): Capabilities {
  if (methods === null) return NO_CAPABILITIES;
  const answers = (method: RpcMethod) => methods.includes(method);
  const has = (method: RpcMethod) => answers(method) && sessionMay(scopes, method);
  return {
    threads: has(RPC_METHODS.threadsSubscribe) && has(RPC_METHODS.threadsStartTurn),
    models: has(RPC_METHODS.threadsHarnesses),
    attachments: has(RPC_METHODS.threadsStageAttachment) && has(RPC_METHODS.threadsAttachmentChunk),
    references: true,
    queue: has(RPC_METHODS.threadsQueueTurn) && has(RPC_METHODS.threadsCancelQueued),
    deleteThread: has(RPC_METHODS.threadsDelete),
    providers: answers(RPC_METHODS.providersList) && answers(RPC_METHODS.providersSave),
    jobResources: has(RPC_METHODS.historyJobResources),
    waitingJobs: has(RPC_METHODS.runnersSubscribeQueue),
    serverUpdate: answers(RPC_METHODS.serverUpdate) && answers(RPC_METHODS.serverUpdateStatus),
    speed: has(RPC_METHODS.historyKindUsage) && has(RPC_METHODS.historyJobTrends),
    checkRelease: answers(RPC_METHODS.serverCheckRelease),
    restartRunners: answers(RPC_METHODS.runnersRestartStatus) && answers(RPC_METHODS.runnersRestartWhenIdle),
    reviews: has(RPC_METHODS.reviewsStatus),
    reviewRuns: has(RPC_METHODS.reviewsStart) && has(RPC_METHODS.reviewsRead),
    github: answers(RPC_METHODS.githubStatus) && answers(RPC_METHODS.githubSignIn),
    moveCi: has(RPC_METHODS.moveCiStatus),
    moveCiSwitch: has(RPC_METHODS.moveCiSetRunner),
    whereRan: has(RPC_METHODS.historyWhereRan),
    moveCiPush: has(RPC_METHODS.moveCiSubscribe),
    reviewsPush: has(RPC_METHODS.reviewsSubscribe),
    githubPush: has(RPC_METHODS.githubSubscribe),
    chat: has(RPC_METHODS.threadsCreateChat),
    reviewBot: answers(RPC_METHODS.githubBotStatus) && answers(RPC_METHODS.githubBotSetup),
    reviewPosting: answers(RPC_METHODS.reviewsSetPost),
    reviewRules: answers(RPC_METHODS.reviewsSetRules),
    reviewInsights: has(RPC_METHODS.reviewsInsights),
    jobLog: has(RPC_METHODS.historyJobLog),
    flakyTests: has(RPC_METHODS.historyFlakyTests),
    jobFailure: has(RPC_METHODS.historyJobFailure),
    reviewDiff: has(RPC_METHODS.reviewsDiff),
    reviewMemory: has(RPC_METHODS.reviewsMemory),
    reviewLinks: has(RPC_METHODS.reviewsLinks),
    reviewReword: has(RPC_METHODS.reviewsReword),
    rerun: has(RPC_METHODS.historyRerunJob),
    alerts: has(RPC_METHODS.alertsStatus),
    machineSetup: has(RPC_METHODS.runnersSetupCheck),
    historySync: has(RPC_METHODS.historySubscribeSync),
    ciSummary: has(RPC_METHODS.historyCiSummary),
  };
}
