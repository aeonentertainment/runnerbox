import assert from "node:assert/strict";
import { test } from "node:test";
import { RPC_METHODS } from "@runnerbox/contracts";
import { capabilitiesOf, NO_CAPABILITIES } from "./serverCapabilities.ts";

const EVERY_METHOD = Object.values(RPC_METHODS);

test("a server older than the question offers none of the newer controls, and a current one all of them", () => {
  assert.deepEqual(capabilitiesOf(null), NO_CAPABILITIES);
  assert.deepEqual(capabilitiesOf(EVERY_METHOD), { threads: true, models: true, attachments: true, references: true, queue: true, deleteThread: true, providers: true, jobResources: true, waitingJobs: true, serverUpdate: true, speed: true, checkRelease: true, restartRunners: true, reviews: true, reviewRuns: true, github: true, moveCi: true, moveCiSwitch: true, whereRan: true, moveCiPush: true, reviewsPush: true, githubPush: true, chat: true, reviewBot: true, reviewPosting: true, reviewRules: true, reviewInsights: true, jobLog: true, jobFailure: true, reviewDiff: true, reviewMemory: true, reviewLinks: true, reviewReword: true, rerun: true, alerts: true, flakyTests: true, machineSetup: true, historySync: true, ciSummary: true });
  // A server that answers but leaves one out: that control alone goes.
  const withoutQueue = EVERY_METHOD.filter((method) => method !== RPC_METHODS.threadsQueueTurn);
  assert.equal(capabilitiesOf(withoutQueue).queue, false);
  assert.equal(capabilitiesOf(withoutQueue).attachments, true);
});

test("a read-only Connect session is offered every view and none of the controls that write", () => {
  const offered = capabilitiesOf(EVERY_METHOD, ["history:read", "runners:read"]);
  // The agent, its composer and chat, rerunning a job and switching a repository's runner, and the
  // setup check, which shows the owner's own account on the machine, and a pull request's whole diff.
  for (const write of ["threads", "chat", "models", "attachments", "queue", "deleteThread", "moveCiSwitch", "rerun", "machineSetup", "reviewDiff", "reviewReword"] as const) assert.equal(offered[write], false, write);
  for (const view of ["jobResources", "waitingJobs", "speed", "reviews", "moveCi", "whereRan", "reviewInsights", "jobLog", "jobFailure", "reviewMemory", "reviewLinks", "alerts", "flakyTests"] as const) assert.equal(offered[view], true, view);
  // These pages show their settings read-only, by the server's own `canConfigure` or the
  // update notice's reason, so they stay.
  for (const readOnly of ["github", "reviewBot", "reviewPosting", "reviewRules", "serverUpdate", "restartRunners"] as const) assert.equal(offered[readOnly], true, readOnly);
});
