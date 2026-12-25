// Loaded with --import before the real CLI, for the README's recording: GitHub becomes a stand-in
// serving a made-up week of one repository, the terminal is a 100-column one, and everything the
// CLI prints is written, with when, to RECORDING_OUT as one JSON line per write.
import { appendFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";

const out = process.env.RECORDING_OUT;
if (!out) throw new Error("RECORDING_OUT names the file the recording goes to.");

const MIN = 60_000;
const now = Date.now();
const started = performance.now();

// The same week every time, from a fixed seed.
let seed = 7;
const random = () => {
  seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
  return seed / 2_147_483_648;
};
const around = (ms: number, spread = 0.15) => Math.round(ms * (1 + (random() * 2 - 1) * spread));

type Run = { id: number; run_attempt: number; created_at: string; updated_at: string; conclusion: string };
type Job = Record<string, unknown> & { run_id: number };

const runs: Run[] = [];
const jobs: Job[] = [];
let jobId = 1000;

// One run and its jobs. Each job is [name, run time, wait, conclusion per attempt].
function addRun(workflow: string, createdMs: number, shape: [string, number, number, string[]][]) {
  const id = runs.length + 1;
  const attempts = Math.max(...shape.map(([, , , conclusions]) => conclusions.length));
  for (const [name, runMs, waitMs, conclusions] of shape) {
    conclusions.forEach((conclusion, index) => {
      const created = createdMs + index * 20 * MIN;
      const start = created + around(waitMs, 0.4);
      jobs.push({
        id: jobId++,
        run_id: id,
        run_attempt: index + 1,
        name,
        conclusion,
        created_at: new Date(created).toISOString(),
        started_at: new Date(start).toISOString(),
        completed_at: new Date(start + around(runMs)).toISOString(),
        runner_name: `runner-${id % 4}`,
        labels: ["ubuntu-latest"],
        head_branch: "main",
        head_sha: id.toString(16).padStart(40, "0"),
        workflow_name: workflow,
      });
    });
  }
  const iso = new Date(createdMs).toISOString();
  runs.push({ id, run_attempt: attempts, created_at: iso, updated_at: iso, conclusion: "success" });
}

const flaky22 = new Set([4, 11, 19, 27]);
for (let index = 0; index < 32; index++) {
  const created = now - (index + 1) * 5 * 3_600_000 + around(30 * MIN);
  addRun("ci", created, [
    ["build", 198_000, 6_000, index === 7 || index === 23 ? ["failure"] : ["success"]],
    ["test (node 22)", 131_000, 6_000, flaky22.has(index) ? ["failure", "success"] : ["success"]],
    ["test (node 24)", 128_000, 6_000, index === 15 ? ["failure", "success"] : ["success"]],
    ["e2e", 250_000, 7_000, ["success"]],
    ["lint", 30_000, 5_000, ["success"]],
  ]);
  // Deploys wait for a runner of their own, and twice that week much longer.
  if (index % 3 === 0) addRun("deploy", created + 15 * MIN, [["deploy", 95_000, index === 9 || index === 21 ? 390_000 : 70_000, ["success"]]]);
}

// GitHub's run list, filtered by `created` and newest first, and each run's jobs. Each answer
// takes a little while, as GitHub's do.
globalThis.fetch = async (input) => {
  await wait(60);
  const url = new URL(String(input));
  if (url.pathname.endsWith("/actions/runs")) {
    const [from = 0, to = 0] = (url.searchParams.get("created") ?? "").split("..").map((time) => Date.parse(time));
    const matching = runs.filter((run) => Date.parse(run.created_at) >= from && Date.parse(run.created_at) <= to + 999).toSorted((a, b) => b.created_at.localeCompare(a.created_at));
    const page = Number(url.searchParams.get("page") ?? 1);
    return Response.json({ total_count: matching.length, workflow_runs: matching.slice((page - 1) * 100, page * 100) });
  }
  const runId = Number(url.pathname.split("/").at(-2));
  return Response.json({ jobs: jobs.filter((job) => job.run_id === runId) });
};

// A terminal 100 columns wide, so the report and its colour come out as they would on one.
for (const stream of [process.stdout, process.stderr]) {
  Object.assign(stream, { isTTY: true, columns: 100 });
  const name = stream === process.stdout ? "out" : "err";
  const write = (chunk: string | Uint8Array) => {
    const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
    appendFileSync(out, `${JSON.stringify({ ms: Math.round(performance.now() - started), stream: name, text })}\n`);
    return true;
  };
  Object.assign(stream, { write });
}
