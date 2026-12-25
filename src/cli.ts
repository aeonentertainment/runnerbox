#!/usr/bin/env node
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import serverPackage from "../apps/server/package.json" with { type: "json" };
import { SERVER_COMMANDS } from "../apps/server/src/commandNames.ts";
import { releaseRepository } from "../apps/server/src/update/releaseRepository.ts";
import { REPO_NAME } from "./github/github-client.ts";
import { localRepo } from "./github/local-repo.ts";
import { renderHost } from "./host/render-host.ts";
import { checkMachine, isReady } from "./setup/check-machine.ts";
import { FIXES, fixScript, isFixId, isScriptFix, USER_FIXES } from "./setup/fixes.ts";
import { switchServeToRelease } from "./setup/serve-release.ts";
import { formatSetup } from "./setup/format-setup.ts";
import { runFix } from "./setup/run-fix.ts";
import { fixesApply, neededRootFixes, rootFixesScript } from "./setup/root-fixes.ts";
import { createLocalProbe, type Probe } from "./setup/probe.ts";
import { loadLauncherConfig } from "./launcher/launcher-config.ts";
import { startRunners } from "./launcher/start-runners.ts";
import { formatSummary } from "./tracking/format-report.ts";
import { jobStepsOf } from "./tracking/job-steps.ts";
import { formatOverview } from "./tracking/format-overview.ts";
import { formatOverviewMarkdown } from "./tracking/format-report-markdown.ts";
import { readInstallLogs } from "./tracking/install-logs.ts";
import { machineDuringJobs } from "./tracking/job-machine.ts";
import { LauncherEventRecord } from "./tracking/launcher-event.ts";
import { summarizeLauncher } from "./tracking/launcher-summary.ts";
import { summarizeMachines } from "./tracking/machine-summary.ts";
import { createRedactor, loadRedactionKey } from "./tracking/redactor.ts";
import { formatWeeklySummary, redactJobs, redactSummary } from "./tracking/weekly-summary.ts";
import { createJobLog, defaultLogPath } from "./tracking/job-log.ts";
import { readSamples } from "./tracking/sample-log.ts";
import { stateDir } from "./tracking/state-dir.ts";
import { groupWorkflow, summarizeJobs } from "./tracking/report.ts";
import { type Overview, overviewOf } from "./tracking/report-overview.ts";
import { syncForReport } from "./tracking/sync-for-report.ts";
import { readMark, type SyncLock, whileSyncLocked } from "./tracking/sync-lock.ts";
import { DAY_MS } from "./tracking/sync-jobs.ts";
import { clockTime, plural, readSoFar } from "./tracking/sync-progress.ts";
import { renderVm } from "./vm/render-vm.ts";
import { loadVmConfig } from "./vm/vm-config.ts";

const USAGE = `Usage:
  runnerbox up --config <file>
  runnerbox setup check [--json]
  runnerbox setup fix <fix> [--print] [--release <version>]
  runnerbox setup fix --needed [--print]
  runnerbox vm render --config <file> --out <dir>
  runnerbox host render --config <file> --out <dir>
  runnerbox report [owner/name] [options]
  runnerbox summary [owner/name] [--since <days>d] [--by labels|runner] [--redact]
  runnerbox serve | pair | mcp-token | link | unlink | link-status | codex-login   (see runnerbox serve --help)
  runnerbox --version

up: keeps runners waiting for jobs in the VM until stopped.
setup check: reads whether this machine is ready to host runnerbox's VM, and why not. Changes nothing.
setup fix: runs one fix that setup check names, as root through sudo. --print shows its script instead.
  --needed checks first and runs every root fix the check names, under one sudo.
  Without a terminal, the first line of stdin is the sudo password, or empty when sudo needs none.
  serve-from-release needs no sudo: it moves serve from a checkout onto a signed release.
vm render: writes the VM's cloud-init seed, firewall and a create.sh to run on the host.
host render: for an install whose jobs run on this Mac's own OS, writes a setup.sh to run with sudo.
summary: markdown from the local logs alone: the slowest jobs, what \`up\` did, and how close
  the machines came to running out. --redact hashes every name with a key kept on this host.
report: copies job history from GitHub to a local log, newest first, then summarizes it.
  Without a name it reports on the GitHub repository this clone came from. Ctrl-C stops
  reading and reports on what was read.
serve: answers the desktop app and agents with this host's history and runner state, read-only.

Report options:
  --repo <owner/name>  Repository to report on, the same as naming it after report
  --since <days>d      How far back to report (default: 7d)
  --workflow <name>    Only include this workflow
  --job <name>         Where one job's time goes, step by step, and on each runner type
  --by labels|runner   Group by the labels jobs asked for (default), or by runner name
                       without its trailing numbers, which tells launchers apart
  --all                List every job, not only the ten that used the most runner time
  --wide               Every column, the median and P90 of each, per runner type
  --markdown           The same report as Markdown, to paste into an issue
  --redact             Hash every name, as summary does
  --full               On a terminal, read everything before reporting, not only the first 30s
  --offline            Report from the local log without calling GitHub
  --help               Show this message`;

const FIRST_ANSWER_MS = 30_000;

// The checkout this runs from: two levels above src/cli.ts.
const checkoutDir = () => fileURLToPath(new URL("..", import.meta.url));

async function main() {
  // The server's commands take their own options, so they're handed over before parsing ours.
  const args = process.argv.slice(2);
  if (SERVER_COMMANDS.includes(args[0] ?? "")) {
    const { runServerCommand } = await import("../apps/server/src/commands.ts");
    return runServerCommand(args);
  }
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      config: { type: "string" },
      out: { type: "string" },
      repo: { type: "string" },
      since: { type: "string", default: "7d" },
      workflow: { type: "string" },
      job: { type: "string" },
      offline: { type: "boolean", default: false },
      by: { type: "string", default: "labels" },
      redact: { type: "boolean", default: false },
      all: { type: "boolean", default: false },
      wide: { type: "boolean", default: false },
      markdown: { type: "boolean", default: false },
      full: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      print: { type: "boolean", default: false },
      needed: { type: "boolean", default: false },
      release: { type: "string" },
      help: { type: "boolean", default: false },
      version: { type: "boolean", default: false },
    },
  });

  if (values.help) return console.log(USAGE);
  // The version is the first word, since an update reads it to check that a download runs here.
  if (values.version) return console.log(releaseRepository === null ? serverPackage.version : `${serverPackage.version} (releases from ${releaseRepository})`);

  if (positionals[0] === "up" && positionals.length === 1 && values.config) {
    return startRunners(values.config);
  }

  if (positionals[0] === "setup" && positionals[1] === "check" && positionals.length === 2) {
    const steps = await checkMachine(createLocalProbe());
    return console.log(values.json ? JSON.stringify({ ready: isReady(steps), steps }) : formatSetup(steps));
  }

  // Fixes are for the user who runs them, such as joining groups; as root they'd change root's own.
  if (positionals[0] === "setup" && positionals[1] === "fix" && process.getuid?.() === 0) {
    throw new Error("Run setup fix as the user runnerbox runs as, not as root. It asks sudo for root itself.");
  }

  if (positionals[0] === "setup" && positionals[1] === "fix" && positionals.length === 2 && values.needed) {
    const probe = createLocalProbe();
    const steps = await checkMachine(probe);
    if (!fixesApply(steps)) throw new Error("Setup fixes are written for Ubuntu 24.04 or newer on x86_64, and this machine isn't that.");
    const ids = neededRootFixes(steps);
    if (ids.length === 0) return console.log("No fix that needs root is needed now.");
    const script = rootFixesScript(ids, probe.user);
    if (values.print) return process.stdout.write(script);
    console.error(`${ids.join(", ")}, as root.`);
    return finishFix(await runFix({ script, input: process.stdin }), probe);
  }

  if (positionals[0] === "setup" && positionals[1] === "fix" && positionals.length === 3) {
    const id = positionals[2] ?? "";
    if (!isFixId(id)) throw new Error(`No fix called "${id}". Fixes: ${[...Object.keys(FIXES), ...Object.keys(USER_FIXES)].join(", ")}.`);
    const probe = createLocalProbe();
    if (!isScriptFix(id)) {
      if (values.print) return console.log(USER_FIXES[id].steps.map((step, index) => `${index + 1}. ${step}`).join("\n"));
      // A release already updates itself; only a checkout has this to do.
      if (releaseRepository !== null) throw new Error("This runnerbox is already a release, which updates itself.");
      await switchServeToRelease({ checkout: checkoutDir(), home: homedir(), node: process.execPath, ...(values.release ? { version: values.release } : {}), log: (line) => console.log(line) });
      return;
    }
    if (values.print) return process.stdout.write(fixScript(id, probe.user));
    console.error(`${FIXES[id].title}, as root.`);
    return finishFix(await runFix({ script: fixScript(id, probe.user), input: process.stdin }), probe);
  }

  if (positionals[0] === "vm" && positionals[1] === "render" && positionals.length === 2 && values.config && values.out) {
    const written = await renderVm(await loadVmConfig(values.config), values.out);
    return console.log(`Wrote ${written.join(", ")} to ${values.out}. Review create.sh, then run it on the host.`);
  }

  if (positionals[0] === "host" && positionals[1] === "render" && positionals.length === 2 && values.config && values.out) {
    const config = await loadLauncherConfig(values.config);
    if (!("host" in config)) throw new Error(`${values.config} has no "host", so its jobs run in a VM. Use vm render.`);
    const written = await renderHost(config, values.out);
    return console.log(`Wrote ${written.join(", ")} to ${values.out}. Review setup.sh and run-job, then run: sudo ${values.out}/setup.sh`);
  }

  const { since: sinceArg, workflow, job, offline, by } = values;
  const [command, named, ...extra] = positionals;
  const days = /^(\d+)d$/.exec(sinceArg)?.[1];
  if (
    (command !== "report" && command !== "summary") ||
    extra.length > 0 ||
    (values.repo !== undefined && named !== undefined && values.repo !== named) ||
    !days ||
    (by !== "labels" && by !== "runner")
  ) {
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }
  // Step names aren't hashed, so a redacted step comparison would still show them.
  if (values.redact && command === "report" && job !== undefined) {
    console.error("--redact can't be used with --job, whose step names it doesn't hash.");
    process.exitCode = 2;
    return;
  }
  const repo = values.repo ?? named ?? localRepo(process.cwd());
  if (repo === null || !REPO_NAME.test(repo)) {
    // What was typed isn't repeated: a pasted URL can carry a token.
    console.error(repo === null ? `Name a repository, as in \`runnerbox ${command} owner/name\`, or run this inside a clone of one from GitHub.` : "That isn't a repository name like owner/name.");
    process.exitCode = 2;
    return;
  }

  const until = new Date();
  const since = new Date(until.getTime() - Number(days) * DAY_MS);
  const store = createJobLog(defaultLogPath(repo));
  const lastDays = days === "1" ? "the last day" : `the last ${plural(Number(days), "day")}`;

  // A summary reads only what's already recorded, so it can run from a timer without a token.
  // Every name the report prints goes through this, so --redact hides it, the empty case's included.
  const redact = values.redact ? createRedactor(await loadRedactionKey(stateDir())) : undefined;
  const shownName = (field: "repo" | "workflow" | "job", name: string) => (redact ? redact(field, name) : name);

  // On a terminal the first answer comes within 30 seconds, from the newest jobs; a timer, script or
  // CI, with no terminal, reads everything.
  const budgetMs = process.stdout.isTTY === true && !values.full ? FIRST_ANSWER_MS : null;
  // One sync of a log at a time: a `serve` or another `report` reading this one is waited for, within
  // the first answer's 30 seconds on a terminal. If those run out, or Ctrl-C comes, while it waits,
  // the report is of what's stored, and says how far back that was read in full.
  const startedAt = Date.now();
  const onWait = ({ pid }: { pid: number }) => console.error(`Waiting for another sync of ${shownName("repo", repo)} to finish (pid ${pid})...`);
  const readAll = (guard: SyncLock["guard"]) =>
    syncForReport({ repo, label: shownName("repo", repo), days: Number(days), since, until, store: guard(store), budgetMs: budgetMs === null ? null : Math.max(1_000, budgetMs - (Date.now() - startedAt)) }).then((result) => ({
      result,
      // A read stopped early, at the first answer's 30 seconds or the rate limit, claims the newest runs it read without a gap.
      covered: result.complete ? { since: since.toISOString(), through: until.toISOString() } : result.readSince ? { since: result.readSince, through: until.toISOString() } : null,
    }));
  const waiting = new AbortController();
  const stopWaiting = () => waiting.abort();
  process.once("SIGINT", stopWaiting);
  const locked = !offline && command === "report" ? await whileSyncLocked(store.path, onWait, readAll, { deadline: budgetMs === null ? Number.POSITIVE_INFINITY : startedAt + budgetMs, signal: waiting.signal }) : undefined;
  process.off("SIGINT", stopWaiting);
  const sync = locked === undefined ? null : locked === null ? await storedOnly(store.path, shownName("repo", repo)) : locked.result;
  // The note on what a sync that stopped early read goes last, under the report it qualifies, and on
  // stdout with it, so a report saved to a file still says it's partial.
  const printNote = () => sync?.note && console.log(`\n${sync.note}`);

  // Oldest first, whatever order syncs appended them in, so steps are listed in the order jobs had
  // them. Workflows named after each pull request are grouped as one, which --workflow can name too.
  const records = (await store.read())
    .filter((record) => Date.parse(record.createdAt) >= since.getTime() && (workflow === undefined || record.workflow === workflow || groupWorkflow(record.workflow) === workflow))
    .map((record) => ({ ...record, workflow: groupWorkflow(record.workflow) }))
    .toSorted((a, b) => a.createdAt.localeCompare(b.createdAt));

  if (command === "summary") {
    const dir = stateDir();
    const inWindow = (time: string) => Date.parse(time) >= since.getTime();
    const samples = (await readSamples(dir)).filter(({ sample }) => inWindow(sample.time));
    const events = (await readInstallLogs(dir, "events.ndjson", LauncherEventRecord)).filter(({ record }) =>
      inWindow(record.startedAt),
    );
    const summary = {
      repo,
      since,
      until,
      jobs: summarizeJobs(records, { by, machine: machineDuringJobs(samples) }),
      launcher: summarizeLauncher(events),
      machines: summarizeMachines(samples),
    };
    const redact = values.redact ? createRedactor(await loadRedactionKey(dir)) : undefined;
    return console.log(formatWeeklySummary(redact ? redactSummary(summary, redact) : summary));
  }

  const ran = records.filter((record) => record.conclusion !== "skipped" && (job === undefined || record.job === job));
  if (ran.length === 0) {
    // A sync that stopped early may simply not have reached them, which its note says.
    const nothing = { repo: shownName("repo", repo), lastDays, workflow: workflow && shownName("workflow", workflow), job: job && shownName("job", job), offline, noWorkflows: sync?.noWorkflows ?? false };
    // A job its `if:` skipped every time is recorded, just never run.
    const skipped = job !== undefined && records.some((record) => record.job === job);
    const sentence = skipped ? `"${job}" was skipped every time in ${lastDays}.` : `${nothingRan(nothing)}${job === undefined ? "" : didYouMean(job, records.map((record) => record.job))}`;
    if (sync?.complete !== false) console.log(sentence);
    return printNote();
  }

  // The verdict speaks for the whole window only after a read of all of it. A read that stopped
  // early covers what it read without a gap, and an offline log the jobs it holds.
  const window = sync?.complete === true ? lastDays : readSoFar(sync ? sync.readSince : (records[0]?.createdAt ?? null));
  // Colour only on a terminal, and never when NO_COLOR is set to anything.
  const color = process.stdout.isTTY === true && !process.env.NO_COLOR;
  const print = (overview: Overview) => console.log(values.markdown ? formatOverviewMarkdown(overview, { repo: shownName("repo", repo), window }) : formatOverview(overview, { color }));

  if (!job) {
    // Samples exist only where `up` runs, so elsewhere the report has no machine columns.
    const machine = machineDuringJobs(await readSamples(stateDir()));
    const summaries = summarizeJobs(records, { by, machine });
    const shown = redact ? redactJobs(summaries, redact) : summaries;
    if (values.wide) {
      console.log(formatSummary(shown));
      return printNote();
    }
    print(overviewOf(shown, { window, all: values.all }));
    return printNote();
  }

  const workflows = [...new Set(records.filter((record) => record.job === job).map((record) => record.workflow ?? "-"))];
  if (workflows.length > 1) {
    throw new Error(`Job "${job}" is in ${workflows.length} workflows: ${workflows.map((name) => `"${name}"`).join(", ")}. Pick one with --workflow.`);
  }
  print(jobStepsOf(records, job, { by, window }));
  printNote();
}

// Up to three recorded job names close to one that matched none: the same but for case, or
// holding it, as "test" for "test (node 22)".
function didYouMean(job: string, names: readonly string[]) {
  const wanted = job.toLowerCase();
  const close = [...new Set(names)].filter((name) => name.toLowerCase() === wanted || name.toLowerCase().includes(wanted)).slice(0, 3);
  return close.length === 0 ? "" : ` Did you mean ${close.map((name) => `"${name}"`).join(", or ")}?`;
}

type NothingRan = { repo: string; lastDays: string; workflow: string | undefined; job: string | undefined; offline: boolean; noWorkflows: boolean };

// The one sentence a report with no jobs prints instead of an empty table.
function nothingRan({ repo, lastDays, workflow, job, offline, noWorkflows }: NothingRan) {
  if (noWorkflows) return `${repo} has no GitHub Actions workflows.`;
  const inWorkflow = workflow === undefined ? "" : ` in the workflow "${workflow}"`;
  const subject = job === undefined ? (workflow === undefined ? `No ${repo} jobs` : `No jobs${inWorkflow}`) : `No job called "${job}"${inWorkflow}`;
  const are = job === undefined ? "are" : "is";
  if (offline) return `${subject} ${are} recorded for ${lastDays}. Run without --offline to read them from GitHub.`;
  return job === undefined && workflow === undefined ? `${repo} ran no Actions jobs in ${lastDays}.` : `${subject} ran in ${lastDays}.`;
}

// The report's note when another process held the log the whole time `report` waited: it reports
// what's stored, read in full as far back as the log's mark says.
async function storedOnly(logPath: string, label: string) {
  const mark = await readMark(logPath);
  const back = mark === null ? "" : ` It holds every run back to ${clockTime(mark.since)}.`;
  return { complete: false, noWorkflows: false, readSince: null, note: `Another process is reading ${label} from GitHub, so this is what's stored.${back} Run it again once that's done.` };
}

// After a fix ran as root: why it stopped, or the check as it now reads.
async function finishFix(code: number, probe: Probe) {
  if (code !== 0) {
    process.exitCode = code;
    return console.error(`The fix stopped with exit code ${code}. Nothing after the failed command ran.`);
  }
  return console.log(formatSetup(await checkMachine(probe)));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  // Exit outright. Other slots may still be looping, and a service manager needs to restart them.
  process.exit(1);
});
