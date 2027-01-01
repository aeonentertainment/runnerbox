// Serves fixture logs with a scripted agent, for driving the app's threads by hand without a
// Claude login:
//   node apps/server/src/testing/serve-fake.ts <empty dir> [--port 4517] [--no-provider] [--older] [--codex] [--updates commit|rollback|unsigned] [--runners <case>] [--account-down] [--unsynced] [--local-models] [--github-only] [--signed-out] [--renamed]
// `--older` answers as a server from before the composer's model menu, attachments, references,
// queue and delete, to see the app hold back what such a server can't do. `--codex` runs the real
// Codex adapter beside the scripted Claude one, with a Codex home under <dir>, signed in with
// `XDG_STATE_HOME=<dir> runnerbox codex-login`; it reaches the machine's `codex`, not the fixtures.
// `--updates` lets the app update it from a local release, ending as the flag says, and restarts
// it on the same port for that (fakeUpdates.ts). Stamp apps/server's version below the app's to
// see the app offer it.
// `--runners` puts the install in one of the Runners page's cases: busy, quiet, failing,
// rebuilding or no-samples. Its busy runners' jobs are ones the stand-in GitHub names, so their
// bays open the running job's dialog.
// `--github-only` is someone with no machine of their own: every job ran on GitHub's runners, and
// there's no install. `--signed-out` starts with no GitHub sign-in and no reviews, ever: with
// `--github-only`, what `runnerbox open` shows someone who has only run it.
// `--unsynced` starts with no job history on disk: the stand-in GitHub holds the fixtures' jobs
// instead, and the server's history sync reads them in as it would from GitHub.
// `--account-down` fails every review as Claude Code does when Claude refuses a lapsed plan, to see
// reviews pause.
// `--local-models` runs a stand-in Ollama on a free loopback port, where Settings, Providers looks
// for one, with a model that calls tools, one that can't and a cloud one, which also reviews: picked
// under Settings, Reviews, it finds the fixture's bug, and the pull request gains a file too big to
// read. Without it, looking finds nothing: the fixture server never asks this machine's real model
// servers.
// `--renamed` has the machine's mDNS responder answer for `example-2`, as after a name conflict, to
// see Settings, Access say so.
// It writes fixtures under <dir>, prints a pairing code, and runs until stopped. Never point it
// at a real state directory. Keep <dir> short: the reproduce socket's path must fit in about
// 100 characters.
import { writeReviewHistory } from "./reviewHistory.ts";
import { rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { ALL_SCOPES } from "@runnerbox/contracts";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as AuthStore from "../auth/AuthStore.ts";
import * as QueueConfig from "../runners/QueueConfig.ts";
import { layerApp } from "../server.ts";
import { fakeAnnounceWiring } from "./fakeAnnounce.ts";
import * as CodexAdapter from "../threads/provider/CodexAdapter.ts";
import { makeFakeProvider } from "./FakeProvider.ts";
import { fakeUpdates } from "./fakeUpdates.ts";
import { startFakeUp } from "./fakeUp.ts";
import { startFakeGitHub } from "./fakeGitHub.ts";
import { localReviewAnswer } from "./fakeLocalReviewer.ts";
import { startFakeModelServer } from "./fakeModelServer.ts";
import { TEST_APP, writeGitHubSession } from "./githubSession.ts";
import { LINUX_IMAGE, writeFixtures } from "./fixtures.ts";
import { createJobLog } from "runnerbox/src/tracking/job-log.ts";
import { markPath } from "runnerbox/src/tracking/sync-lock.ts";
import { makeReviewFixture, QUEUE_PAGE, SHOWCASE_SCRIPT } from "./reviewFixture.ts";
import { RUNNER_SCENARIOS, writeRunnerScenario } from "./runnerScenarios.ts";


const { values, positionals } = parseArgs({ allowPositionals: true, options: { port: { type: "string", default: "4517" }, "no-provider": { type: "boolean", default: false }, older: { type: "boolean", default: false }, codex: { type: "boolean", default: false }, updates: { type: "string" }, runners: { type: "string" }, "account-down": { type: "boolean", default: false }, unsynced: { type: "boolean", default: false }, "local-models": { type: "boolean", default: false }, "github-only": { type: "boolean", default: false }, "signed-out": { type: "boolean", default: false }, renamed: { type: "boolean", default: false } } });
// What a server from before the composer work doesn't answer.
const OLDER_SERVER_LACKS = [
  "server.methods",
  "threads.harnesses",
  "threads.delete",
  "threads.stageAttachment",
  "threads.attachmentChunk",
  "threads.discardAttachment",
  "threads.attachment",
  "threads.queueTurn",
  "threads.cancelQueued",
] as const;
const target = positionals[0];
if (!target) {
  console.error("Usage: node apps/server/src/testing/serve-fake.ts <empty dir> [--port 4517] [--no-provider] [--older] [--codex]");
  process.exit(2);
}
const stateDir = join(resolve(target), "runnerbox");
const fixtures = await writeFixtures(stateDir, Date.now());
// The branch whose test fails in its own code is the signed-in user's open pull request.
const ownHead = fixtures.jobs["owner/name"]?.findLast((job) => job.branch === "feat/gate" && job.conclusion === "failure")?.headSha;
if (values["github-only"]) await onGitHubOnly(stateDir, ["owner/name", "owner/other"]);
const unsynced = values.unsynced ? await takeJobLogs(stateDir, ["owner/name", "owner/other"]) : [];
const scenario = RUNNER_SCENARIOS.find((name) => name === values.runners);
if (values.runners !== undefined && !scenario) {
  console.error(`--runners is one of ${RUNNER_SCENARIOS.join(", ")}.`);
  process.exit(2);
}
// Its state is rewritten like a running `up`'s, so it never reads as stale.
const runners = scenario ? await writeRunnerScenario(stateDir, Date.now(), scenario) : null;
if (runners) setInterval(runners.heartbeat, 10_000);
// Its queue poll asks a local stand-in for GitHub, with a made-up token in a file beside the
// fixtures, and never reads a real report.env or reaches GitHub.
// Its first pull request is a real branch of a small repository made beside the fixtures, so a
// review really fetches and reads it.
// With --local-models, the pull request gains a file too big for a local model to read.
const bigFixtures = values["local-models"] ? { "src/fixtures.ts": `${Array.from({ length: 500 }, (_, index) => `export const fixture${index + 1} = ${index + 1};`).join("\n")}\n` } : {};
const reviewed = makeReviewFixture(join(resolve(target), "git"), { base: { "src/queuePage.ts": QUEUE_PAGE }, head: { "src/queuePage.ts": QUEUE_PAGE, ...bigFixtures } });
const fakeGitHub = await startFakeGitHub(Date.now(), reviewed, runners?.running, ownHead ? { branch: "feat/gate", headSha: ownHead } : undefined, unsynced);
const fakeReportEnv = join(resolve(target), "report.env");
await writeFile(fakeReportEnv, "GITHUB_TOKEN=not-a-real-token\n", { mode: 0o600 });
// It starts signed in to the stand-in as octocat, with reviews on for owner/name since two hours ago,
// so nothing open is reviewed unasked. Signing in again goes through the stand-in's device flow.
if (!values["signed-out"]) {
  await writeGitHubSession(stateDir);
  await writeFile(join(stateDir, ".server", "reviews.json"), JSON.stringify({ v: 1, repos: ["owner/name"], since: { "owner/name": new Date(Date.now() - 2 * 3_600_000).toISOString() } }), { mode: 0o600 });
  await writeReviewHistory(stateDir, Date.now());
}
const FAKE_GITHUB = { apiBase: fakeGitHub.apiBase, gitBase: reviewed.gitBase, loginBase: fakeGitHub.apiBase, app: TEST_APP, reportEnvPath: fakeReportEnv, timing: { pollMs: 20_000, slowMs: 120_000, maxBackoffMs: 300_000, idleMs: 60_000, checkMs: 1_000 } };

const fake = makeFakeProvider({
  available: !values["no-provider"],
  delayMs: 120,
  review: values["account-down"] ? [{ fail: "Claude Code can't use your Claude subscription, usually because your plan has ended or a payment is past due", account: { kind: "refused", resetsAt: null } }] : [{ text: "Reading the change and what calls it." }, ...SHOWCASE_SCRIPT],
  monitor: {
    costUsd: 0.006,
    steps: [
      { tool: "machine_samples", input: { days: 7, maxPoints: 200 } },
      { tool: "launcher_events", input: { days: 7 } },
      { text: "The machine, not the code. The VM's memory fell to about a tenth while two jobs ran, and the job's container was stopped for it. Raising the VM's memory floor would make a second job wait for room. Ask me here to propose it if you want that." },
    ],
  },
  turns: [
    [
      { text: "Checking the samples and launcher events around that attempt." },
      { tool: "machine_samples", input: { days: 7, maxPoints: 200 } },
      { tool: "launcher_events", input: { days: 7 } },
      { tool: "install_settings", input: { install: "example" } },
      {
        tool: "propose_change",
        input: {
          install: "example",
          changes: [{ path: "memoryFloor.vmMiB", to: 4000 }],
          reason: "The VM fell to a tenth of its memory while two jobs ran, and the test container was killed for it. A floor of 4000 MiB keeps a second job from starting until there's room.",
        },
      },
      {
        // Markdown, as answers are shown: a list, code, a GitHub link and one the app shows as text.
        text: "Confirmed: the machine.\n\n- The VM's available memory fell to about a tenth of its total during the failed attempt.\n- Its runner's container exited `137`, the kernel's out-of-memory kill.\n- The retry on the same commit [passed](https://github.com/owner/name/actions/runs/5217) with plenty free.\n\nI proposed raising `memoryFloor.vmMiB` from 1500 to 4000 MiB, so a second job waits until there's room. It changes nothing until you approve it. More on exit 137 [here](https://example.com/oom). Press Reproduce if you want me to rerun the test step on its own.",
      },
    ],
    [
      { text: "Installing dependencies, then rerunning the test step." },
      { tool: "repro_exec", input: { command: "pnpm install --frozen-lockfile", timeoutSec: 300 } },
      { tool: "repro_exec", input: { command: "pnpm test", timeoutSec: 600 } },
      { text: "The test step passes in the container: 214 tests in 3 minutes, close to its typical time. With room in the VM the code is fine, so it was the machine running short of memory." },
    ],
    [{ text: "Looking at which steps grew. The test step took most of the extra time, " }, { hang: true }],
    [{ tool: "list_runs", input: { repo: "owner/name", days: 7 } }, { fail: "The provider stopped answering." }],
  ],
});

// Port 9 is discard, which nothing listens on.
const ollama = values["local-models"]
  ? await startFakeModelServer({
      dialect: "ollama",
      delayMs: 120,
      models: [
        { name: "gpt-oss:20b", tools: true, context: 131_072, sizeBytes: 13_793_441_566, parameters: "20.9B" },
        { name: "qwen3:8b", tools: true, context: 40_960, sizeBytes: 5_225_387_923, parameters: "8.2B" },
        { name: "gemma3:4b", tools: false, context: 131_072, sizeBytes: 3_338_801_804, parameters: "4.3B" },
        { name: "gpt-oss:120b-cloud", tools: true, context: 131_072, cloud: true },
      ],
      // Calls the tool it's offered first, then answers once it has a result.
      answerFor: (body) => {
        const reviewing = localReviewAnswer(body);
        if (reviewing !== null) return reviewing;
        const text = JSON.stringify(body);
        if (text.includes('"role":"tool"')) return [{ text: text.includes("runner_count") ? "There are 3 runners." : "The machine, not the code: the VM ran short of memory while two jobs ran." }];
        return text.includes('"runner_count"') ? [{ tool: "runner_count", arguments: "{}" }] : [{ text: "Checking the inbox. " }, { tool: "ci_inbox", arguments: '{"days":14}' }];
      },
    })
  : null;
const localPorts = { ollama: ollama?.port ?? 9, lmstudio: 9, llamacpp: 9, vllm: 9 };

// `up`'s reproduce socket for the fixtures' install, over a pretend VM. With no install, none.
if (!values["github-only"]) await startFakeUp(join(stateDir, "example"), {
  currentImage: LINUX_IMAGE,
  run: (command) =>
    command.startsWith("pnpm install")
      ? { exitCode: 0, output: "Lockfile is up to date, resolution step is skipped\nPackages: +612\nDone in 9.4s\n" }
      : { exitCode: 0, output: " Test Files  38 passed (38)\n      Tests  214 passed (214)\n   Duration  3m 02s\n" },
});

// Set by an update the app runs, to stop the server and start it again.
let restart = Deferred.makeUnsafe<void>();
if (values.updates !== undefined && values.updates !== "commit" && values.updates !== "rollback" && values.updates !== "unsigned") throw new Error("--updates is commit, rollback or unsigned.");
const updates = values.updates ? await fakeUpdates(join(resolve(target), "install"), stateDir, values.updates, () => Deferred.doneUnsafe(restart, Exit.void)) : undefined;

const serve = (first: boolean) =>
  Effect.scoped(
    Effect.gen(function* () {
      const context = yield* Layer.build(
        layerApp({ host: "127.0.0.1", port: Number(values.port), tunnelPort: null, stateDir, label: "example", provider: fake.layer, ...(values.codex ? { codex: CodexAdapter.layer } : {}), withoutMethods: values.older ? OLDER_SERVER_LACKS : [], queue: QueueConfig.layerTest(FAKE_GITHUB), announce: fakeAnnounceWiring(values.renamed), localPorts, ...(updates ? { updates } : {}) }),
      );
      if (first) {
        const { code } = yield* Context.get(context, AuthStore.AuthStore).createPairingCode(ALL_SCOPES);
        console.log(`Serving fixtures from ${stateDir} on http://127.0.0.1:${values.port}. Pairing code: ${code}`);
      } else console.log("Restarted after an update.");
      yield* Deferred.await(restart);
    }),
  );

const program = Effect.gen(function* () {
  for (let first = true; ; first = false) {
    yield* serve(first);
    restart = Deferred.makeUnsafe<void>();
    // A real restart takes a moment, long enough for the app to see the socket go.
    yield* Effect.sleep("1500 millis");
  }
});
Effect.runFork(program);

// The repos' job logs as records, with the files and their read marks removed.
async function takeJobLogs(dir: string, repos: ReadonlyArray<string>) {
  const taken = await Promise.all(
    repos.map(async (repo) => {
      const log = createJobLog(join(dir, `${repo.replace("/", "__")}.ndjson`));
      const records = await log.read();
      await rm(log.path);
      await rm(markPath(log.path), { force: true });
      return records;
    }),
  );
  return taken.flat();
}

// The repos' jobs as if each ran on GitHub's runner of the same OS, and no install at all.
async function onGitHubOnly(dir: string, repos: ReadonlyArray<string>) {
  await rm(join(dir, "example"), { recursive: true, force: true });
  for (const repo of repos) {
    const log = createJobLog(join(dir, `${repo.replace("/", "__")}.ndjson`));
    const records = (await log.read()).map((record) => (record.labels.includes("self-hosted") ? { ...record, labels: ["ubuntu-latest"], runner: record.runner === null ? null : `GitHub Actions ${record.jobId % 90}` } : record));
    await writeFile(log.path, records.map((record) => `${JSON.stringify(record)}\n`).join(""), { mode: 0o600 });
  }
}
