import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { openSession, pairWithCode } from "@runnerbox/client-runtime";
import { createProof, createProofKey } from "@runnerbox/connect/dpop";
import { ALL_SCOPES, type Review, type ReviewsView } from "@runnerbox/contracts";
import * as Effect from "effect/Effect";
import { TEST_GRANT, writeTestLink } from "../testing/connectGrant.ts";
import { TEST_APP, USER_TOKEN, writeGitHubSession } from "../testing/githubSession.ts";
import { startTestServer } from "../testing/testServer.ts";

const TIMING = { pollMs: 50, slowMs: 300, maxBackoffMs: 400, idleMs: 200, checkMs: 20 };
const HOUR_MS = 3_600_000;
const ago = (hours: number) => new Date(Date.now() - hours * HOUR_MS).toISOString();
const sha = (digit: number) => String(digit).repeat(40);

// A stand-in for GitHub with the App on owner/name and owner/other, reviews on for both since a
// month ago. Open on owner/name: 7. Merged there: 5, never reviewed; 4, reviewed after it merged;
// 3, reviewed while open; 2, a bot's; 6, merged 7 and a half days ago, never reviewed. 1 closed
// without merging. Merged on owner/other: 11, never reviewed. No pull request's own page is served,
// so the pass can't start a review of any.
async function fakeGitHub() {
  const pull = (repo: string, number: number, mergedAt: string | null, login = "someone") => ({ number, title: `Change ${number}`, draft: false, user: { login }, head: { ref: `fix/${number}`, sha: sha(number % 10), repo: { full_name: repo } }, base: { ref: "main" }, created_at: ago(24 * 20), updated_at: mergedAt ?? ago(1), merged_at: mergedAt });
  const server = createServer((request, response) => {
    const path = request.url ?? "";
    const json = (status: number, body: unknown) => void response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    if (request.headers.authorization !== `Bearer ${USER_TOKEN}`) return json(401, {});
    if (path.startsWith("/user/installations?")) return json(200, { installations: [{ id: 11, repository_selection: "selected", account: { login: "owner" } }] });
    if (path.startsWith("/user/installations/11/repositories?")) return json(200, { total_count: 2, repositories: [{ full_name: "owner/name" }, { full_name: "owner/other" }] });
    if (path.startsWith("/repos/owner/name/pulls?state=closed&")) {
      return json(200, [pull("owner/name", 4, ago(1)), pull("owner/name", 5, ago(2)), pull("owner/name", 3, ago(3)), pull("owner/name", 2, ago(4), "helper[bot]"), pull("owner/name", 1, null), pull("owner/name", 6, ago(24 * 7.5))]);
    }
    if (path.startsWith("/repos/owner/other/pulls?state=closed&")) return json(200, [pull("owner/other", 11, ago(5))]);
    if (path.startsWith("/repos/owner/name/pulls?")) return json(200, [{ ...pull("owner/name", 7, null), updated_at: ago(30) }]);
    if (path.startsWith("/repos/owner/other/pulls?")) return json(200, []);
    return json(404, {});
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  return { apiBase: `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`, close: () => new Promise((resolve) => server.close(resolve)) };
}

const review = (number: number, merged: boolean): Review => ({
  id: `kept-${number}`, repo: "owner/name", number, title: `Change ${number}`, author: "someone", branch: `fix/${number}`, base: "main", headSha: sha(number), additions: 3, deletions: 1, changedFiles: 1,
  state: "done", startedAt: ago(0.5), finishedAt: ago(0.4), model: "opus", costUsd: null, filesRead: 2, score: 3, impact: "medium", reach: null, verdict: null,
  findings: [{ priority: "P1", title: "A gone runner keeps its job", path: "src/queue.ts", startLine: 4, endLine: 6, body: "It stays assigned.", rule: null, code: [] }], problem: null,
  ...(merged ? { merged: true as const } : {}),
});

async function start() {
  const github = await fakeGitHub();
  const server = await startTestServer({
    prepare: async (stateDir) => {
      await writeGitHubSession(stateDir);
      const month = ago(24 * 30);
      await writeFile(join(stateDir, ".server", "reviews.json"), JSON.stringify({ v: 1, repos: ["owner/name", "owner/other"], since: { "owner/name": month, "owner/other": month } }));
      const dir = join(stateDir, ".server", "reviews", "owner", "name");
      await mkdir(dir, { recursive: true });
      for (const [number, merged] of [[4, true], [3, false]] as const) await writeFile(join(dir, `${number}.json`), JSON.stringify({ v: 1, reviews: [review(number, merged)] }));
    },
    queue: { apiBase: github.apiBase, app: TEST_APP, reportEnvPath: "/nonexistent/report.env", timing: TIMING },
  });
  const app = async (use: (client: Effect.Success<ReturnType<typeof openSession>>["client"]) => Effect.Effect<ReviewsView, unknown>) => {
    const { code } = await server.createPairingCode(ALL_SCOPES);
    const { token } = await Effect.runPromise(pairWithCode(server.baseUrl, code, "app"));
    return Effect.runPromise(Effect.scoped(Effect.flatMap(openSession(server.baseUrl, token), ({ client }) => use(client))));
  };
  // A Connect session, through the tunnel, as the relay's credential would make one.
  const connected = async () => {
    const key = await createProofKey();
    const prove = (request: { method: string; url: string }) => createProof(key, request);
    await writeTestLink(server.stateDir);
    const bound = await Effect.runPromise(server.auth.createPairingCode(ALL_SCOPES, { proofKeyThumbprint: key.thumbprint, connect: TEST_GRANT }));
    const { token } = await Effect.runPromise(pairWithCode(server.tunnelBaseUrl, bound.code, "connect", prove));
    return Effect.runPromise(Effect.scoped(Effect.flatMap(openSession(server.tunnelBaseUrl, token, prove), ({ client }) => client["reviews.status"]())));
  };
  return { server, app, connected, close: () => Promise.all([server.close(), github.close()]) };
}

const shown = (view: ReviewsView) => (view.merged ?? []).map((row) => [row.repo, row.number, row.ended === true ? "ended" : row.review === undefined ? "owed" : `reviewed, ${row.review.p1} P1`]);

test("the view lists what merged owing a review, what went a week without one, and what was reviewed after merging, on the repositories it reads open ones of, to a Connect session as to the owner", async () => {
  const { server, app, connected, close } = await start();
  try {
    await server.checkReviews();
    const expected = [
      ["owner/name", 4, "reviewed, 1 P1"],
      ["owner/name", 5, "owed"],
      ["owner/other", 11, "owed"],
      ["owner/name", 6, "ended"],
    ];
    const owner = await app((client) => client["reviews.status"]());
    assert.deepEqual(shown(owner), expected);
    assert.deepEqual(owner.pulls.map((pull) => pull.number), [7]);
    // What a row is shown and opened with, and nothing that decides a skip.
    const { openedAt: _opened, mergedAt: _merged, ...row } = owner.merged?.find((each) => each.number === 5) ?? {};
    assert.deepEqual(row, { repo: "owner/name", number: 5, title: "Change 5", author: "someone", branch: "fix/5", base: "main", headSha: sha(5) });
    const connect = await connected();
    assert.deepEqual(shown(connect), expected);

    // Turned off, a repository's merges leave the view at once, before the pass reads again.
    await app((client) => client["reviews.setRepo"]({ repo: "owner/other", review: false }));
    assert.deepEqual(shown(await connected()), expected.filter(([repo]) => repo === "owner/name"));
    assert.deepEqual(shown(await app((client) => client["reviews.status"]())), expected.filter(([repo]) => repo === "owner/name"));
  } finally {
    await close();
  }
});
