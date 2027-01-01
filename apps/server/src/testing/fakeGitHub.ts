import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { JobRecord } from "runnerbox/src/tracking/job-record.ts";
import { actionsHistory } from "./actionsHistory.ts";
import { MERGED_FIXTURE } from "./reviewHistory.ts";

// A stand-in for GitHub's Actions and releases API, for the fake server: owner/name has two runs queued, one
// holding a job for example-linux and one for example-docker, and one job for a hosted label. It
// answers with ETags like GitHub, so a repeated look is a 304. It also answers as GitHub with the
// App installed on owner/name, owner/other and the repositories below, with three pull requests open on owner/name, the
// second with a run going, and the ones reviewHistory.ts says merged lately, and owner/name's and owner/other's workflows and variables for Move CI, to any token, and signs a server in as octocat a few seconds after it
// asks for a code. owner/other isn't set up for Move CI until something POSTs `/fake/commit`, which
// commits its patch as someone would; posting again takes it back out.
// `code` is the first pull request's real commits and diff, from reviewFixture.ts, so it can be reviewed.
// `running` are a runners scenario's busy runners: owner/runners then has one run going, with a job
// on each of them partway through its steps, one that passed elsewhere and one still queued.
// A failing test job's log, in GitHub's format.
const SAMPLE_LOG = [
  "2026-11-20T10:00:00.0000000Z Current runner version: '2.330.0'",
  "2026-11-20T10:00:00.1000000Z Runner name: 'example-1'",
  "2026-11-20T10:00:01.0000000Z ##[group]Run actions/checkout@v4",
  "2026-11-20T10:00:01.1000000Z Syncing repository: owner/name",
  "2026-11-20T10:00:03.0000000Z ##[endgroup]",
  "2026-11-20T10:00:03.1000000Z ##[group]Run pnpm install --frozen-lockfile",
  "2026-11-20T10:00:09.0000000Z Done in 5.9s",
  "2026-11-20T10:00:09.1000000Z ##[endgroup]",
  "2026-11-20T10:00:09.2000000Z ##[group]Run pnpm test",
  ...Array.from({ length: 40 }, (_, index) => `2026-11-20T10:00:${String(10 + Math.floor(index / 2)).padStart(2, "0")}.0000000Z \u001b[32m✔\u001b[0m queue test ${index + 1}`),
  "2026-11-20T10:00:31.0000000Z \u001b[31m✖\u001b[0m a job whose runner is gone waits again",
  "2026-11-20T10:00:31.0500000Z   AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:",
  "2026-11-20T10:00:31.1000000Z     actual: 1.12,",
  "2026-11-20T10:00:31.1500000Z     expected: 1.13,",
  "2026-11-20T10:00:31.1700000Z       at TestContext.<anonymous> (file:///home/runner/work/name/name/src/queue.test.ts:42:9)",
  "2026-11-20T10:00:31.2000000Z ##[error]Process completed with exit code 1.",
  "2026-11-20T10:00:31.3000000Z ##[endgroup]",
  "2026-11-20T10:00:32.0000000Z Cleaning up orphan processes",
  "",
].join("\n");

// The repositories the App is installed on. owner/lib, owner/docs and owner/infra are only there
// to be linked to owner/name's reviews.
const REPOSITORIES = [
  { name: "owner/name", visibility: "private" },
  { name: "owner/other", visibility: "private" },
  { name: "owner/lib", visibility: "private" },
  { name: "owner/docs", visibility: "public" },
  { name: "owner/infra", visibility: "private" },
] as const;

// `own` is a branch whose open pull request is the signed-in user's, at the commit its check fails on.
// `history` is the job records its Actions history is made of (actionsHistory.ts).
export async function startFakeGitHub(
  now: number,
  code?: { readonly baseSha: string; readonly headSha: string; readonly diff: string },
  running: ReadonlyArray<{ readonly runner: string; readonly job: string; readonly startedAt: string }> = [],
  own?: { readonly branch: string; readonly headSha: string },
  history: ReadonlyArray<JobRecord> = [],
) {
  const actions = actionsHistory(history);
  const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
  // A job on one of `running`, started when its runner took it: set up and checked out, and now
  // installing or, past 45 seconds, testing.
  const runningJob = (each: (typeof running)[number], index: number) => {
    const start = Date.parse(each.startedAt);
    const at = (seconds: number) => new Date(start + seconds * 1000).toISOString();
    const done = (name: string, from: number, to: number) => ({ name, status: "completed", conclusion: "success", started_at: at(from), completed_at: at(to) });
    const going = (name: string, from: number) => ({ name, status: "in_progress", conclusion: null, started_at: at(from), completed_at: null });
    const waiting = (name: string) => ({ name, status: "queued", conclusion: null, started_at: null, completed_at: null });
    const testing = now - start > 45_000;
    return {
      id: 2101 + index,
      name: each.job,
      workflow_name: "ci",
      status: "in_progress",
      conclusion: null,
      labels: ["self-hosted", "example-linux"],
      created_at: at(-5),
      started_at: each.startedAt,
      runner_name: each.runner,
      html_url: `https://github.com/owner/runners/actions/runs/21/job/${2101 + index}`,
      steps: [done("Set up job", 0, 4), done("Checkout", 4, 6), ...(testing ? [done("Install dependencies", 6, 45), going("Test", 45)] : [going("Install dependencies", 6), waiting("Test")]), waiting("Build"), waiting("Post Checkout")],
    };
  };
  const elsewhere = (id: number, name: string, status: string, conclusion: string | null) => ({ id, name, workflow_name: "ci", status, conclusion, labels: ["ubuntu-24.04"], created_at: ago(4) });
  const runs = { workflow_runs: [{ id: 7, created_at: ago(6) }, { id: 8, created_at: ago(2) }] };
  let jobs = 0;
  const job = (name: string, label: string, minutes: number, run: number) => ({
    name,
    workflow_name: "ci",
    status: "queued",
    labels: ["self-hosted", label],
    created_at: ago(minutes),
    html_url: `https://github.com/owner/name/actions/runs/${run}/job/${(jobs += 1)}`,
  });
  const pull = (number: number, title: string, branch: string, opened: number, changed: number, draft = false) => ({ number, title, draft, user: { login: "someone" }, head: { ref: branch, sha: String(number % 10).repeat(40), repo: { full_name: "owner/name" } }, base: { ref: "main" }, created_at: ago(opened), updated_at: ago(changed) });
  const workflow = (text: string) => ({ encoding: "base64", content: Buffer.from(text).toString("base64") });
  // owner/other's one job, which needs Docker for its database.
  const otherCi = (runsOn: string) => `jobs:\n  test:\n    runs-on: ${runsOn}\n    services:\n      db:\n        image: postgres\n    steps:\n      - run: make test\n`;
  const first = { ...pull(41, "The queue shows a job once its runner is gone", "fix/queue-gone-runner", 180, 12), ...(code ? { head: { ref: "fix/queue-gone-runner", sha: code.headSha, repo: { full_name: "owner/name" } } } : {}) };
  const replies: Record<string, unknown> = {
    "/user": { login: "octocat" },
    "/user/installations?per_page=100": { installations: [{ id: 1, repository_selection: "selected", account: { login: "owner" }, html_url: "https://github.com/settings/installations/1", permissions: { contents: "read", actions_variables: "write" } }] },
    "/user/installations/1/repositories?per_page=100&page=1": { total_count: REPOSITORIES.length, repositories: REPOSITORIES.map(({ name }) => ({ full_name: name })) },
    // Each by name and by GitHub's ID, with who can see it, for linking one to another.
    ...Object.fromEntries(
      REPOSITORIES.flatMap((repository, index) => {
        const answer = { id: index + 1, full_name: repository.name, visibility: repository.visibility, default_branch: "main" };
        return [
          [`/repos/${repository.name}`, answer],
          [`/repositories/${index + 1}`, answer],
        ];
      }),
    ),
    "/repos/owner/name/pulls?state=open&sort=updated&direction=desc&per_page=100&page=1": [
      first,
      ...(own ? [{ ...pull(42, "Gate merges on the queue check", own.branch, 2900, 300), user: { login: "octocat" }, head: { ref: own.branch, sha: own.headSha, repo: { full_name: "owner/name" } } }] : []),
      pull(40, "Restart runners from About", "feat/restart-from-about", 1500, 95),
      pull(38, "Try a smaller image for lint", "experiment/lint-image", 4300, 2900, true),
    ],
    // Closed, the newest change first: the merges reviewHistory.ts keeps reviews of, and 39 and 37.
    "/repos/owner/name/pulls?state=closed&sort=updated&direction=desc&per_page=100&page=1": [
      ...MERGED_FIXTURE.map((merged) => ({ ...pull(merged.number, merged.title, `fix/${merged.number}`, merged.opened * 60, merged.hours * 60), user: { login: merged.author }, head: { ref: `fix/${merged.number}`, sha: merged.head, repo: { full_name: "owner/name" } }, merged_at: ago(merged.hours * 60) })),
      ...(code ? [{ ...first, number: 39, title: "Keep a waiting job when its runner goes", updated_at: ago(30), merged_at: ago(30) }, { ...first, number: 37, title: "Stream job logs", updated_at: ago(1440), merged_at: null }] : []),
    ].toSorted((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at)),
    ...(code
      ? {
          "/repos/owner/name/pulls/41": { ...first, state: "open", body: "A job stayed assigned to a runner that had gone.\n\nNow it waits again.", base: { ref: "main", sha: code.baseSha }, additions: 7, deletions: 3, changed_files: 1 },
          // 39 merged with the same change before any review read it, and 37 closed without merging, so neither is listed.
          "/repos/owner/name/pulls/39": { ...first, number: 39, title: "Keep a waiting job when its runner goes", state: "closed", merged_at: ago(30), body: "", base: { ref: "main", sha: code.baseSha }, additions: 7, deletions: 3, changed_files: 1 },
          "/repos/owner/name/pulls/37": { ...first, number: 37, title: "Stream job logs", state: "closed", merged_at: null, body: "", base: { ref: "main", sha: code.baseSha }, additions: 7, deletions: 3, changed_files: 1 },
        }
      : {}),
    "/repos/owner/name/actions/runs?status=queued&per_page=20": runs,
    ...(running.length > 0
      ? {
          "/repos/owner/runners/actions/runs?status=in_progress&per_page=20": { workflow_runs: [{ id: 21, created_at: ago(4), head_branch: "fix/queue", pull_requests: [{ number: 482 }] }] },
          "/repos/owner/runners/actions/runs/21/jobs?filter=latest&per_page=100": { jobs: [elsewhere(2100, "lint", "completed", "success"), ...running.map(runningJob), elsewhere(2199, "release", "queued", null)] },
        }
      : {}),
    "/repos/owner/name/actions/runs/7/jobs?filter=latest&per_page=100": { jobs: [job("e2e", "example-linux", 6, 7), { ...job("lint", "ubuntu-24.04", 6, 7), labels: ["ubuntu-24.04"] }] },
    "/repos/owner/name/actions/runs/8/jobs?filter=latest&per_page=100": { jobs: [job("integration", "example-docker", 2, 8)] },
    // Pull request 40's checks: one passed on a hosted runner, one still running.
    [`/repos/owner/name/actions/runs?head_sha=${"0".repeat(40)}&per_page=100&page=1`]: { total_count: 1, workflow_runs: [{ id: 9, run_attempt: 1, name: "ci", head_sha: "0".repeat(40), status: "in_progress", conclusion: null }] },
    "/repos/owner/name/actions/runs/9/attempts/1/jobs?per_page=100&page=1": {
      total_count: 2,
      jobs: [
        { run_id: 9, run_attempt: 1, workflow_name: "ci", name: "lint", status: "completed", conclusion: "success", started_at: ago(94), completed_at: ago(93) },
        { run_id: 9, run_attempt: 1, workflow_name: "ci", name: "e2e", status: "in_progress", conclusion: null, started_at: ago(4), completed_at: null },
      ],
    },
    // Move CI: build reads the runner variable, e2e and lint don't yet, and release picks from a matrix.
    "/repos/owner/name/contents/.github/workflows": [{ type: "file", path: ".github/workflows/ci.yml" }, { type: "file", path: ".github/workflows/release.yml" }],
    "/repos/owner/name/contents/.github/workflows/ci.yml": workflow(
      "jobs:\n  build:\n    runs-on: ${{ vars.LINUX_RUNNER || 'ubuntu-24.04' }}\n    steps:\n      - run: make\n  e2e:\n    runs-on: ubuntu-latest\n    services:\n      db:\n        image: postgres\n    steps:\n      - run: make e2e\n  lint:\n    runs-on: ubuntu-24.04\n    steps:\n      - run: make lint\n",
    ),
    "/repos/owner/name/contents/.github/workflows/release.yml": workflow("jobs:\n  release:\n    strategy:\n      matrix:\n        os: [ubuntu-latest, macos-15]\n    runs-on: ${{ matrix.os }}\n    steps:\n      - run: make release\n"),
    "/repos/owner/other/contents/.github/workflows": [{ type: "file", path: ".github/workflows/ci.yml" }],
    "/repos/owner/other/contents/.github/workflows/ci.yml": workflow(otherCi("ubuntu-latest")),
    // The fixtures' gh is 2.45.0, well behind; their runner is the newest.
    "/repos/cli/cli/releases/latest": { tag_name: "v2.83.0", published_at: new Date(now - 14 * 86_400_000).toISOString() },
    "/repos/cli/cli/releases/tags/v2.45.0": { tag_name: "v2.45.0", published_at: "2024-02-07T00:00:00Z" },
    "/repos/actions/runner/releases/latest": { tag_name: "v2.338.2", published_at: new Date(now - 25 * 86_400_000).toISOString() },
    "/repos/actions/runner/releases/tags/v2.338.2": { tag_name: "v2.338.2", published_at: new Date(now - 25 * 86_400_000).toISOString() },
  };
  // Each repository's variables, which the Runners page's switch sets and deletes.
  const variablesOf = new Map([["name", new Map<string, string>()], ["other", new Map<string, string>()]]);
  const variablesPath = /^\/repos\/owner\/(name|other)\/actions\/variables(?:\/(\w+))?(?:\?.*)?$/;
  // Whether owner/other's patch is committed, which each POST to /fake/commit flips.
  let committed = false;
  // The device flow: a code that's approved on the second time it's asked about.
  let polls = 0;
  const server = createServer((request, response) => {
    const path = request.url ?? "";
    const json = (body: unknown) => void response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
    if (path === "/login/device/code") {
      polls = 0;
      return json({ device_code: "not-a-real-device-code", user_code: "WDJB-MJHT", verification_uri: `${base()}/login/device`, expires_in: 900, interval: 2 });
    }
    // A review posted on a pull request, or its comment rewritten: taken, and answered as GitHub would.
    const comment = /^\/repos\/owner\/name\/issues\/(?:(\d+)\/comments|comments\/(\d+))$/.exec(path);
    if (comment && (request.method === "POST" || request.method === "PATCH")) {
      request.resume();
      const id = Number(comment[2] ?? 9000 + Number(comment[1]));
      return void response.writeHead(comment[2] ? 200 : 201, { "content-type": "application/json" }).end(JSON.stringify({ id, html_url: `https://github.com/owner/name/pull/${comment[1] ?? 41}#issuecomment-${id}` }));
    }
    if (path === "/fake/commit" && request.method === "POST") {
      committed = !committed;
      replies["/repos/owner/other/contents/.github/workflows/ci.yml"] = workflow(otherCi(committed ? "${{ vars.LINUX_RUNNER || 'ubuntu-latest' }}" : "ubuntu-latest"));
      return json({ committed });
    }
    if (path === "/login/oauth/access_token") return json((polls += 1) < 2 ? { error: "authorization_pending" } : { access_token: "not-a-real-user-token", expires_in: 28_800, refresh_token: "not-a-real-refresh-token", refresh_token_expires_in: 15_897_600 });
    const rate = { "x-ratelimit-remaining": "4900", "x-ratelimit-limit": "5000", "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 3600) };
    const variable = variablesPath.exec(path);
    if (variable) {
      let text = "";
      request.on("data", (chunk) => (text += chunk));
      request.on("end", () => {
        const variables = variablesOf.get(variable[1] ?? "") ?? new Map<string, string>();
        const name = variable[2];
        const sent = text ? (JSON.parse(text) as { name: string; value: string }) : null;
        if (request.method === "GET") return json({ total_count: variables.size, variables: [...variables].map(([key, value]) => ({ name: key, value })) });
        if (request.method === "POST" && sent) return void (variables.set(sent.name, sent.value), response.writeHead(201, rate).end("{}"));
        if (name === undefined || !variables.has(name)) return void response.writeHead(404, rate).end("{}");
        if (request.method === "PATCH" && sent) variables.set(name, sent.value);
        else variables.delete(name);
        response.writeHead(204, rate).end();
      });
      return;
    }
    const synced = actions(path);
    // A little slower than GitHub, so a page reading it can be seen to fill.
    if (synced !== null) return void setTimeout(() => response.writeHead(200, { ...rate, "content-type": "application/json" }).end(JSON.stringify(synced)), 250);
    if (request.method === "POST" && /^\/repos\/owner\/(?:name|other)\/actions\/jobs\/\d+\/rerun$/.test(path)) return void response.writeHead(201, { ...rate, "content-type": "application/json" }).end("{}");
    // Any job's log, by way of a redirect to the stand-in's own storage, as GitHub sends one.
    const logOf = /^\/repos\/owner\/(?:name|other)\/actions\/jobs\/(\d+)\/logs$/.exec(path);
    if (logOf) return void response.writeHead(302, { ...rate, location: `${base()}/storage/logs/${logOf[1]}` }).end();
    if (path.startsWith("/storage/logs/")) return void response.writeHead(200, { "content-type": "text/plain" }).end(SAMPLE_LOG);
    if (code && path === `/repos/owner/name/compare/${code.baseSha}...${code.headSha}`) return void response.writeHead(200, { ...rate, "content-type": "text/plain" }).end(code.diff);
    const reply = replies[path] ?? (path.includes("/actions/runs?") ? { total_count: 0, workflow_runs: [] } : undefined);
    if (reply === undefined) return void response.writeHead(404, rate).end("{}");
    const body = JSON.stringify(reply);
    const etag = `"${createHash("sha1").update(body).digest("hex")}"`;
    if (request.headers["if-none-match"] === etag) return void response.writeHead(304, { ...rate, etag }).end();
    response.writeHead(200, { ...rate, etag, "content-type": "application/json" }).end(body);
  });
  const base = () => {
    const address = server.address();
    return `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  };
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { apiBase: base() };
}
