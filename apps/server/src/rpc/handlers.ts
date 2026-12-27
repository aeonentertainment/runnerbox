import { ConnectPolicyError, RelayGitHubAccessError, RPC_METHODS, RPC_SCOPES, RunnerboxRpcGroup, sentReviews, sentView, StateReadError, type TurnRequest } from "@runnerbox/contracts";
import * as Alerts from "../alerts/Alerts.ts";
import * as Announcement from "../announce/Announcement.ts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import type { Session } from "../auth/AuthStore.ts";
import * as AuthStore from "../auth/AuthStore.ts";
import * as DailyTotals from "../history/DailyTotals.ts";
import * as Reruns from "../reruns/Reruns.ts";
import * as FlakyTests from "../flaky/FlakyTests.ts";
import * as JobLogs from "../jobLogs/JobLogs.ts";
import * as JobHistory from "../history/JobHistory.ts";
import type { LogReadError } from "../history/StateLogs.ts";
import * as Inbox from "../inbox/Inbox.ts";
import * as InboxState from "../inbox/InboxState.ts";
import * as LauncherLogs from "../runners/LauncherLogs.ts";
import * as RunnerQueue from "../runners/RunnerQueue.ts";
import * as HistorySync from "../history/HistorySync.ts";
import * as RunnersExplained from "../runners/RunnersExplained.ts";
import * as MachineSetup from "../setup/MachineSetup.ts";
import * as RunnerState from "../runners/RunnerState.ts";
import * as DailyHealth from "../runners/DailyHealth.ts";
import * as Monitors from "../monitors/Monitors.ts";
import * as Proposals from "../proposals/Proposals.ts";
import * as CloudLink from "../cloud/CloudLink.ts";
import * as GitHub from "../github/GitHub.ts";
import * as ReviewBot from "../github/ReviewBot.ts";
import * as MoveCi from "../moveCi/MoveCi.ts";
import * as ReviewRuns from "../reviews/ReviewRuns.ts";
import * as ReviewMemory from "../reviews/ReviewMemory.ts";
import * as ReviewLinks from "../reviews/links/ReviewLinks.ts";
import * as Reviews from "../reviews/Reviews.ts";
import * as ReviewWatch from "../reviews/ReviewWatch.ts";
import * as Threads from "../threads/Threads.ts";
import * as AccountStore from "../accounts/AccountStore.ts";
import * as Providers from "../accounts/Providers.ts";
import * as LocalModels from "../localModels/LocalModels.ts";
import * as Attachments from "../attachments/Attachments.ts";
import * as EnvironmentIdentity from "../environment/EnvironmentIdentity.ts";
import * as RunnerRestarts from "../runners/RunnerRestarts.ts";
import * as ServerUpdate from "../update/ServerUpdate.ts";

const toWire = Effect.mapError((error: LogReadError) => new StateReadError({ what: error.what }));
// The link's consent to the relay's GitHub access check, as clients see it.
const gitHubAccessOf = (link: CloudLink.LinkState | null) => ({ relayUrl: link?.relayUrl ?? null, allowed: link?.relayChecksGitHubAccess === true });
const toAccessError = Effect.mapError((error: CloudLink.CloudLinkError | CloudLink.NotLinked) => new RelayGitHubAccessError({ reason: error._tag === "NotLinked" ? "not_linked" : "unreadable" }));
const toPolicyError = Effect.mapError((error: CloudLink.CloudLinkError | CloudLink.NotLinked) => new ConnectPolicyError({ reason: error._tag === "NotLinked" ? "not_linked" : "unreadable" }));

// Each handler decodes nothing itself (the RPC layer did), calls one service method and maps its
// error to the wire's. Built per connection, since access methods act as that connection's session.
// Every method this build answers, less any a test server leaves out to act as an older build.
export const layer = (session: Session, answered: ReadonlyArray<string> = Object.values(RPC_METHODS)) =>
  RunnerboxRpcGroup.toLayer(
    Effect.gen(function* () {
      const history = yield* JobHistory.JobHistory;
      const dailyTotals = yield* DailyTotals.DailyTotals;
      const launcher = yield* LauncherLogs.LauncherLogs;
      const runnerState = yield* RunnerState.RunnerState;
      const machine = yield* MachineSetup.MachineSetup;
      const queue = yield* RunnerQueue.RunnerQueue;
      const historySync = yield* HistorySync.HistorySync;
      const explained = yield* RunnersExplained.RunnersExplained;
      const health = yield* DailyHealth.DailyHealth;
      const inbox = yield* Inbox.Inbox;
      const inboxState = yield* InboxState.InboxState;
      const auth = yield* AuthStore.AuthStore;
      const threads = yield* Threads.Threads;
      const proposals = yield* Proposals.Proposals;
      const monitors = yield* Monitors.Monitors;
      // The same scopes the server checks on monitors.save, so the switch is never offered when saving would be refused.
      const canConfigureMonitors = RPC_SCOPES[RPC_METHODS.monitorsSave].every((scope) => session.scopes.includes(scope));
      const github = yield* GitHub.GitHub;
      const reviewBot = yield* ReviewBot.ReviewBot;
      const cloud = yield* CloudLink.CloudLink;
      const moveCi = yield* MoveCi.MoveCi;
      // The same scopes the server checks on moveCi.setRunner, so the switch is never offered when it would be refused.
      const mayMove = { switch: RPC_SCOPES[RPC_METHODS.moveCiSetRunner].every((scope) => session.scopes.includes(scope)) };
      const reviews = yield* Reviews.Reviews;
      const memory = yield* ReviewMemory.ReviewMemory;
      const links = yield* ReviewLinks.ReviewLinks;
      const jobLogs = yield* JobLogs.JobLogs;
      const reruns = yield* Reruns.Reruns;
      const flakyTests = yield* FlakyTests.FlakyTests;
      const reviewRuns = yield* ReviewRuns.ReviewRuns;
      const reviewWatch = yield* ReviewWatch.ReviewWatch;
      const alerts = yield* Alerts.Alerts;
      const mayAlert = { configure: RPC_SCOPES[RPC_METHODS.alertsSetRules].every((scope) => session.scopes.includes(scope)) };
      // The same scopes the server checks on reviews.setRepo and reviews.start, so a switch or a button is never offered when it would be refused.
      const mayReview = {
        configure: RPC_SCOPES[RPC_METHODS.reviewsSetRepo].every((scope) => session.scopes.includes(scope)),
        review: RPC_SCOPES[RPC_METHODS.reviewsStart].every((scope) => session.scopes.includes(scope)),
      };
      // Who approved, as `up` logs it: the session, never its token.
      const approver = { id: session.id, label: session.label };
      const accounts = yield* AccountStore.AccountStore;
      const providers = yield* Providers.Providers;
      const localModels = yield* LocalModels.LocalModels;
      const attachments = yield* Attachments.Attachments;
      const identity = yield* EnvironmentIdentity.EnvironmentIdentity;
      const serverUpdate = yield* ServerUpdate.ServerUpdate;
      const restarts = yield* RunnerRestarts.RunnerRestarts;
      const announcement = yield* Announcement.Announcement;
      // A turn's files are the ones this session staged, and its tools follow this session's scopes.
      const turnOptions = ({ attachments: ids, ...rest }: Omit<TurnRequest, "id" | "text">): Threads.TurnOptions => ({
        ...rest,
        attachments: ids ? { sessionId: session.id, ids } : undefined,
        scopes: session.scopes,
      });
      return {
        "history.repos": () => history.repos.pipe(toWire),
        "history.subscribeSync": () => historySync.changes,
        "history.overview": ({ days }) => history.overview(days).pipe(toWire),
        "history.jobSummaries": (input) => history.jobSummaries(input).pipe(toWire),
        "history.stepComparison": (input) => history.stepComparison(input).pipe(toWire),
        "history.runs": (input) => history.runs(input).pipe(toWire),
        "history.weeklySummary": (input) => history.weeklySummary(input).pipe(toWire),
        "history.kindUsage": ({ days }) => history.kindUsage(days).pipe(toWire),
        "history.jobTrends": (input) => history.jobTrends(input).pipe(toWire),
        "history.whereRan": ({ days }) => history.whereRan(days).pipe(toWire),
        "history.ciSummary": (input) => history.ciSummary(input).pipe(toWire),
        "history.dailyTotals": ({ days, repo }) =>
          dailyTotals.days(days, repo).pipe(Effect.mapError((error) => new StateReadError({ what: error._tag === "ReviewError" ? "reviews" : error.what }))),
        "history.jobLog": ({ repo, jobId }) => jobLogs.read(repo, jobId),
        "history.jobFailure": ({ repo, jobId }) => jobLogs.failure(repo, jobId),
        "history.flakyTests": ({ days }) => flakyTests.list(days).pipe(toWire),
        "history.rerunJob": ({ repo, jobId }) => reruns.rerun(repo, jobId).pipe(Effect.as({})),
        "history.jobResources": (input) =>
          history.jobResources(input).pipe(Effect.mapError((error) => new StateReadError({ what: error._tag === "JobNotFound" ? `job ${error.jobId}` : error.what }))),
        "inbox.list": ({ days, reviews, paused, runners }) => inbox.list(days, reviews === true, reviews === true && paused === true, runners === true).pipe(toWire),
        "inbox.settle": ({ id }) => inboxState.settle(id),
        "inbox.unsettle": ({ id, settledAt }) => inboxState.unsettle(id, settledAt),
        "inbox.snooze": ({ id, until }) => inboxState.snooze(id, until),
        "inbox.wake": ({ id }) => inboxState.wake(id),
        "runners.events": ({ days }) => launcher.events(days).pipe(toWire),
        "runners.samples": ({ days, maxPoints }) => launcher.samples(days, maxPoints).pipe(toWire),
        "runners.state": () => runnerState.current.pipe(toWire),
        "runners.cpuUse": () => machine.cpuUse,
        "runners.setupCheck": () => machine.status,
        "runners.explain": ({ days }) => explained.explain(days).pipe(toWire),
        "runners.health": ({ days }) => health.report(days).pipe(toWire),
        "runners.subscribeState": () => runnerState.changes.pipe(Stream.mapError((error) => new StateReadError({ what: error.what }))),
        "runners.subscribeQueue": () => queue.changes,
        "access.sessions": () => auth.list(session.id).pipe(Effect.orDie),
        "access.createPairingCode": ({ scopes }) =>
          auth.delegatePairingCode(session, scopes).pipe(Effect.catchTags({ AuthStoreError: Effect.die })),
        "access.revokeSession": ({ id }) =>
          auth.revoke(id).pipe(Effect.catchTags({ AuthStoreError: Effect.die })),
        "threads.provider": () => threads.provider,
        "threads.list": ({ subject }) => threads.list(subject),
        "threads.read": ({ id }) => threads.read(id),
        "threads.create": ({ subject, days }) => threads.create(subject, days),
        "threads.createChat": () => threads.createChat,
        "threads.harnesses": () => threads.harnesses,
        "threads.startTurn": ({ id, text, ...rest }) => threads.startTurn(id, text, turnOptions(rest)),
        "threads.queueTurn": ({ id, text, ...rest }) => threads.queueTurn(id, text, turnOptions(rest)),
        "threads.cancelQueued": ({ id }) => threads.cancelQueued(id),
        "threads.delete": ({ id }) => threads.remove(id),
        "threads.stageAttachment": (file) => attachments.stage(session.id, file),
        "threads.attachmentChunk": (chunk) => attachments.chunk(session.id, chunk),
        "threads.discardAttachment": ({ id }) => attachments.discard(session.id, id),
        "threads.attachment": ({ threadId, id }) => attachments.stream(threadId, id),
        "threads.interrupt": ({ id }) => threads.interrupt(id),
        "threads.subscribe": ({ id }) => threads.subscribe(id),
        "threads.checkReproduce": ({ id }) => threads.checkReproduce(id),
        "threads.startReproduce": ({ id, network }) => threads.startReproduce(id, network),
        "threads.stopReproduce": ({ id }) => threads.stopReproduce(id),
        "proposals.list": () => proposals.list.pipe(Effect.map((all) => ({ proposals: all, canApprove: session.scopes.includes("changes:approve") }))),
        "proposals.approve": ({ id, hash, when }) => proposals.approve(id, hash, when, approver),
        "proposals.decline": ({ id }) => proposals.decline(id, approver),
        "proposals.revert": ({ id }) => proposals.revert(id, approver),
        "alerts.status": () => alerts.status(mayAlert),
        "alerts.setRules": ({ rules }) => alerts.setRules(rules, mayAlert),
        "monitors.status": () => monitors.status(canConfigureMonitors),
        "monitors.save": (settings) => monitors.save(settings),
        "monitors.markRead": ({ itemId }) => monitors.markRead(itemId),
        // A local model's reviews go under keys of their own, which an older app doesn't read.
        "reviews.status": () => reviewWatch.status(mayReview).pipe(Effect.map(sentView)),
        "reviews.subscribe": () => reviewWatch.changes(mayReview).pipe(Stream.map(sentView)),
        "github.status": () => github.status(mayReview),
        "github.subscribe": () => github.changes(mayReview),
        "github.signIn": () => github.signIn(mayReview),
        "github.cancelSignIn": () => github.cancelSignIn(mayReview),
        "github.signOut": () => github.signOut(mayReview),
        "github.botStatus": () => reviewBot.status,
        "github.botSetup": ({ redirectBase, organization }) => reviewBot.startSetup(redirectBase, organization),
        "github.botRemove": () => reviewBot.remove,
        "connect.githubAccess": () => cloud.state.pipe(Effect.map(gitHubAccessOf), toAccessError),
        "connect.setGitHubAccess": ({ allowed }) => cloud.setRelayChecksGitHubAccess(allowed).pipe(Effect.map(gitHubAccessOf), toAccessError),
        "connect.policy": () => cloud.policy.pipe(toPolicyError),
        "connect.setPolicy": (policy) => cloud.setPolicy(policy).pipe(toPolicyError),
        "moveCi.status": () => moveCi.status(mayMove),
        "moveCi.subscribe": () => moveCi.changes(mayMove),
        "moveCi.setRunner": ({ repo, variable, label }) => moveCi.setRunner(repo, variable, label, mayMove),
        "reviews.setRepo": ({ repo, review }) => reviews.setRepo(repo, review, mayReview, session).pipe(Effect.map(sentView)),
        "reviews.setPost": ({ repo, post }) => reviews.setPost(repo, post, mayReview, session).pipe(Effect.map(sentView)),
        "reviews.setModel": ({ model }) => reviewWatch.setModel(model, mayReview).pipe(Effect.map(sentView)),
        "reviews.setAccount": ({ accountId }) => reviewWatch.setAccount(accountId, mayReview).pipe(Effect.map(sentView)),
        "reviews.setLocalPosting": ({ post }) => reviewWatch.setLocalPosting(post, mayReview).pipe(Effect.map(sentView)),
        "reviews.setRules": ({ rules }) => reviews.setRules(rules, mayReview, session).pipe(Effect.map(sentView)),
        "reviews.setLimits": ({ limits }) => reviews.setLimits(limits, mayReview).pipe(Effect.map(sentView)),
        "reviews.insights": ({ days }) => reviews.insights(days),
        "reviews.recentPulls": () => reviews.recentPulls(session),
        "reviews.memory": () => memory.all,
        "reviews.remember": ({ repo, text, from }) => memory.remember(repo, text, session, from),
        "reviews.reword": ({ repo, id, text }) => memory.reword(repo, id, text, session),
        "reviews.forget": ({ repo, id }) => memory.forget(repo, id, session),
        "reviews.links": ({ repo }) => links.of(repo),
        // Only a session that may change access links a repository that isn't public; Connect never may.
        "reviews.setLinks": ({ repo, links: asks }) => links.set(repo, asks, session, { nonPublic: session.scopes.includes("access:write") }),
        "reviews.read": ({ repo, number }) => reviewRuns.read(repo, number, mayReview.review).pipe(Effect.map(sentReviews)),
        "reviews.diff": ({ repo, number, headSha }) => reviewRuns.diff(repo, number, headSha),
        // Pressing Review, which also reviews a pull request that merged.
        "reviews.start": ({ repo, number }) => reviewRuns.start(repo, number, { merged: true }),
        "reviews.stop": ({ repo, number }) => reviewRuns.stop(repo, number),
        "accounts.list": () => accounts.list,
        "accounts.save": (input) => accounts.save(input),
        "accounts.remove": ({ id }) => accounts.remove(id),
        "accounts.setDefault": ({ id }) => accounts.setDefault(id),
        "providers.list": () => providers.list,
        "providers.save": (input) => providers.save(input),
        "local.discover": () => localModels.discover,
        "local.inspect": (input) => localModels.inspect(input),
        "local.test": (input) => localModels.test(input),
        "server.methods": () => Effect.succeed(answered),
        "server.about": () => Effect.succeed({ label: identity.descriptor.label, serverVersion: identity.descriptor.serverVersion, protocolVersion: identity.descriptor.protocolVersion }),
        "server.updateStatus": () => serverUpdate.status,
        "server.update": ({ version }) => serverUpdate.update(version),
        "server.checkRelease": ({ version }) => serverUpdate.checkRelease(version),
        "server.announcement": () => announcement.status,
        "server.setAnnouncement": ({ enabled }) => announcement.setEnabled(enabled),
        "runners.restartStatus": ({ install }) => restarts.status(install),
        // Who asked, as `up` logs it: the session, never its token.
        "runners.restartWhenIdle": ({ install }) => restarts.restartWhenIdle(install, { session: session.id, label: session.label }),
      };
    }),
  );
