import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

// A small git repository standing in for owner/name on GitHub's git host, with one branch a pull
// request would carry. `gitBase` is what a test server fetches from instead of github.com.

const QUEUE = `export type Job = { readonly id: number; readonly runner: string | null };

// Jobs waiting for a runner, oldest first.
export function waiting(jobs: ReadonlyArray<Job>) {
  return jobs.filter((job) => job.runner === null);
}
`;
const QUEUE_CHANGED = `export type Job = { readonly id: number; readonly runner: string | null };

// Jobs waiting for a runner, oldest first. A job whose runner has gone waits again.
export function waiting(jobs: ReadonlyArray<Job>, gone: ReadonlyArray<string>) {
  return jobs.filter((job) => job.runner === null || gone.includes(job.runner));
}

export function label(job: Job) {
  return job.runner.toUpperCase();
}
`;

// `files` adds files, by path, to the base commit and to the head commit, such as a review brief.
export function makeReviewFixture(root: string, files: { readonly base?: Readonly<Record<string, string>>; readonly head?: Readonly<Record<string, string>> } = {}) {
  const repo = join(root, "owner", "name.git");
  mkdirSync(join(repo, "src"), { recursive: true });
  const write = (added: Readonly<Record<string, string>> = {}) => {
    for (const [path, text] of Object.entries(added)) {
      mkdirSync(dirname(join(repo, path)), { recursive: true });
      writeFileSync(join(repo, path), text);
    }
  };
  const git = (...args: ReadonlyArray<string>) =>
    execFileSync("git", args, {
      cwd: repo,
      encoding: "utf8",
      env: { PATH: process.env.PATH ?? "", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "Someone", GIT_AUTHOR_EMAIL: "someone@example.com", GIT_COMMITTER_NAME: "Someone", GIT_COMMITTER_EMAIL: "someone@example.com" },
    }).trim();
  git("init", "--quiet", "--initial-branch=main", ".");
  // A commit is asked for by its ID, as GitHub allows.
  git("config", "uploadpack.allowAnySHA1InWant", "true");
  writeFileSync(join(repo, "src", "queue.ts"), QUEUE);
  writeFileSync(join(repo, "AGENTS.md"), "# example\n\n- Every exported function says what it returns.\n");
  write(files.base);
  git("add", ".");
  git("commit", "--quiet", "-m", "The queue lists waiting jobs");
  const baseSha = git("rev-parse", "HEAD");
  git("switch", "--quiet", "-c", "fix/queue-gone-runner");
  writeFileSync(join(repo, "src", "queue.ts"), QUEUE_CHANGED);
  write(files.head);
  git("add", ".");
  git("commit", "--quiet", "-m", "A job whose runner is gone waits again");
  const headSha = git("rev-parse", "HEAD");
  return { gitBase: root, baseSha, headSha, diff: `${git("diff", `${baseSha}...${headSha}`)}\n` };
}

// What a scripted reviewer does with it: reads the changed file, looks for callers, and hands in one finding.
export const REVIEW_SCRIPT = [
  { tool: "read_file", input: { path: "src/queue.ts" } },
  { tool: "search_code", input: { pattern: "waiting\\(", glob: "src/**" } },
  { tool: "list_files", input: {} },
  {
    tool: "submit_review",
    input: {
      score: 3,
      impact: "medium",
      reach: "Reaches every list of waiting jobs and the new job label.",
      verdict: "Fix the label for a job with no runner before merging.",
      summary: "A job whose runner has gone is listed as waiting again, so the queue picks it up. Jobs also get a label made from their runner's name.",
      flow: [
        { from: "Queue page", to: "Server", says: "list waiting jobs" },
        { from: "Server", to: "Runner list", says: "which runners are gone" },
        { from: "Server", to: "Queue page", says: "waiting jobs, with labels" },
      ],
      findings: [
        {
          priority: "P1",
          title: "A waiting job has no label",
          path: "src/queue.ts",
          startLine: 8,
          endLine: 10,
          body: "label() calls toUpperCase on job.runner, which is null for every job still waiting, so listing the queue throws. Return a fixed label when runner is null.",
          shows: "the queue lists a job no runner has taken yet",
          replacement: "export function label(job: Job) {\n  return job.runner?.toUpperCase() ?? \"WAITING\";\n}",
          rule: null,
        },
      ],
    },
  },
] as const;

// A page beside the change that calls the queue, unchanged, for a finding outside the change.
export const QUEUE_PAGE = `import { type Job } from "./queue.ts";

// The queue page's rows.
export function rows(jobs: ReadonlyArray<Job>) {
  return jobs.filter((job) => job.runner === null).map((job) => job.id);
}
`;

// What the fake server's reviewer hands in, to see a review's findings at their lines: two on one
// line, a long one, and one on code outside the change. Tests keep REVIEW_SCRIPT, which has one.
export const SHOWCASE_SCRIPT = REVIEW_SCRIPT.map((step) => {
  if (step.tool !== "submit_review") return step;
  const extra = [
    { priority: "P2", title: "A job's label changes when it's retried on another runner", path: "src/queue.ts", startLine: 9, endLine: 9, body: "The label is the runner's name, so the same job shows under two labels across a retry.", shows: "a job fails on one runner and passes on the next", rule: null },
    {
      priority: "P2",
      title: "The gone list is searched once for every job",
      path: "src/queue.ts",
      startLine: 5,
      endLine: 5,
      body: "For each job, includes() walks the whole list of gone runners, so a queue of 2,000 jobs after an outage of 300 runners makes 600,000 comparisons on every refresh of the queue page. Build a Set from gone once, before the filter, and ask it instead; the filter then costs one lookup a job, and the page stays quick however many runners go at once.",
      shows: "many runners go at once, as when a machine restarts",
      rule: null,
    },
    { priority: "P2", title: "The queue page still counts only jobs with no runner", path: "src/queuePage.ts", startLine: 5, endLine: 5, body: "It doesn't call waiting(), so a job whose runner is gone shows on the server's list and not on the page.", shows: "a runner goes while its job is queued", rule: null },
  ] as const;
  return { ...step, input: { ...step.input, findings: [...step.input.findings, ...extra] } };
});
