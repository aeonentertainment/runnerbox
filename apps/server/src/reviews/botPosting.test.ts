import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openSession, pairWithCode } from "@runnerbox/client-runtime";
import { ALL_SCOPES, type AuthScope, DEFAULT_REVIEW_RULES, receivedReviews, type Review } from "@runnerbox/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { makeFakeProvider } from "../testing/FakeProvider.ts";
import { startFakeModelServer } from "../testing/fakeModelServer.ts";
import { localReviewAnswer } from "../testing/fakeLocalReviewer.ts";
import { TEST_APP, USER_TOKEN, writeGitHubSession } from "../testing/githubSession.ts";
import { makeReviewFixture, REVIEW_SCRIPT } from "../testing/reviewFixture.ts";
import { startStandInRelay } from "../testing/standInRelay.ts";
import { startTestServer } from "../testing/testServer.ts";

// Reviews posted as the App with a bot pass from the linked relay, on a real server, against a
// stand-in relay and a stand-in GitHub that tells the owner's token from a pass.

const TIMING = { pollMs: 50, slowMs: 300, maxBackoffMs: 400, idleMs: 200, checkMs: 20 };
const PASS = /^Bearer (not-a-real-pass-[\w-]+)$/;

// GitHub's API for owner/name with pull request 7 open. It answers the owner's token and any pass
// the stand-in relay made, and keeps who asked for what. A comment can be rewritten only by
// whoever left it, as GitHub lets the App rewrite only its own. `script.refusePasses` answers every
// pass with 403, as after the App lost a permission, `script.refuseDeletes` every delete, and
// `script.loseComments` makes each new comment but answers 502, as when the answer is lost. Every
// pass is the App's bot user, whichever machine asked for it. A pull request's comments are listed
// as GitHub lists them: those changed since `since`, in the order they were made, a page at a time.
// `script.merged` merges pull request 7, which then isn't listed, and `script.gone` answers 404 for it.
async function fakeGitHub(code: ReturnType<typeof makeReviewFixture>) {
  const script = { refusePasses: false, refuseDeletes: false, loseComments: false, merged: false, gone: false };
  const asked: Array<{ readonly method: string; readonly path: string; readonly by: "owner" | "bot" }> = [];
  const comments = new Map<number, { readonly by: "owner" | "bot"; readonly at: string; readonly body: string; readonly changed?: string }>();
  let next = 900;
  const server = createServer((request, response) => {
    const path = request.url ?? "";
    const method = request.method ?? "GET";
    const json = (status: number, body: unknown) => void response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    const auth = request.headers.authorization ?? "";
    const by = auth === `Bearer ${USER_TOKEN}` ? "owner" : PASS.test(auth) ? "bot" : null;
    if (by === null) return json(401, {});
    asked.push({ method, path, by });
    if (by === "bot" && script.refusePasses) return json(403, {});
    const chunks: Array<Buffer> = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const sent: unknown = chunks.length === 0 ? null : JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const text = typeof sent === "object" && sent !== null && "body" in sent && typeof sent.body === "string" ? sent.body : "";
      const pull = { number: 7, title: "A job whose runner is gone waits again", state: script.merged ? "closed" : "open", merged_at: script.merged ? "2020-01-03T10:00:00Z" : null, body: "", draft: false, user: { login: "someone" }, head: { ref: "fix/queue-gone-runner", sha: code.headSha, repo: { full_name: "owner/name" } }, base: { ref: "main", sha: code.baseSha }, additions: 7, deletions: 3, changed_files: 1, created_at: "2020-01-01T10:00:00Z", updated_at: "2020-01-02T10:00:00Z" };
      const comment = /^\/repos\/owner\/name\/issues\/comments\/(\d+)$/.exec(path);
      const id = Number(comment?.[1]);
      const made = (made: number) => ({ id: made, html_url: `https://github.com/owner/name/pull/7#issuecomment-${made}` });
      if (method === "POST" && path === "/repos/owner/name/issues/7/comments") {
        comments.set(next, { by, at: new Date().toISOString(), body: text });
        return script.loseComments ? void (next++, json(502, {})) : json(201, made(next++));
      }
      if (method === "GET" && path.startsWith("/repos/owner/name/issues/7/comments?")) {
        const query = new URL(path, "http://github.invalid").searchParams;
        const [since, size, page] = [query.get("since") ?? "", Number(query.get("per_page") ?? 30), Number(query.get("page") ?? 1)];
        const author = (made: "owner" | "bot") => (made === "bot" ? { login: `${TEST_APP.slug}[bot]`, type: "Bot" } : { login: "owner", type: "User" });
        const listed = [...comments].filter(([, each]) => (each.changed ?? each.at) >= since).toSorted(([a], [b]) => a - b);
        return json(200, listed.slice((page - 1) * size, page * size).map(([id, each]) => ({ ...made(id), created_at: each.at, updated_at: each.changed ?? each.at, body: each.body, user: author(each.by) })));
      }
      const old = comments.get(id);
      if (comment && method === "PATCH") return old === undefined ? json(404, {}) : old.by !== by ? json(403, {}) : (comments.set(id, { ...old, body: text, changed: new Date().toISOString() }), json(200, made(id)));
      if (comment && method === "DELETE") return script.refuseDeletes ? json(403, {}) : comments.delete(id) ? void response.writeHead(204).end() : json(404, {});
      if (method === "POST" && /^\/repos\/owner\/name\/statuses\/[0-9a-f]{40}$/.test(path)) return json(201, {});
      if (method === "POST" && path === "/repos/owner/name/pulls/7/reviews") return json(200, { id: 500 });
      if (path.startsWith("/user/installations?")) return json(200, { installations: [{ id: 11, repository_selection: "selected", account: { login: "owner" } }] });
      if (path.startsWith("/user/installations/11/repositories?")) return json(200, { total_count: 1, repositories: [{ full_name: "owner/name" }] });
      if (path.startsWith("/repos/owner/name/pulls?")) return json(200, script.merged ? [] : [pull]);
      if (path === "/repos/owner/name/pulls/7") return script.gone ? json(404, {}) : json(200, pull);
      if (path === `/repos/owner/name/compare/${code.baseSha}...${code.headSha}`) return void response.writeHead(200).end(code.diff);
      json(404, {});
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  // A GraphQL query, as for a pull request's issues, is a read.
  const reads = () => asked.filter(({ method, path }) => method === "GET" || path === "/graphql");
  const writes = () => asked.filter((each) => !reads().includes(each));
  return { apiBase: `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`, script, asked, reads, writes, comments, close: () => new Promise((resolve) => server.close(resolve)) };
}

// Everything written to stdout and stderr while a test runs, as the server's log.
function captureLog() {
  const written: string[] = [];
  const streams = [process.stdout, process.stderr] as const;
  const originals = streams.map((stream) => stream.write.bind(stream));
  streams.forEach((stream, index) => {
    stream.write = ((chunk: string | Uint8Array, ...rest: never[]) => {
      written.push(String(chunk));
      return originals[index]?.(chunk, ...rest) ?? true;
    }) as typeof stream.write;
  });
  return { text: () => written.join(""), restore: () => streams.forEach((stream, index) => void (stream.write = originals[index] as typeof stream.write)) };
}

// A file gone before it's read was a temporary one the server renamed into place, read under its own name.
async function filesUnder(dir: string): Promise<string> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  const read = (path: string) => readFile(path, "latin1").catch((error: unknown) => (error instanceof Error && "code" in error && error.code === "ENOENT" ? "" : Promise.reject(error)));
  const texts = await Promise.all(entries.filter((entry) => entry.isFile()).map((entry) => read(join(entry.parentPath, entry.name))));
  return texts.join("\n");
}

type Shared = { readonly code: ReturnType<typeof makeReviewFixture>; readonly github: Awaited<ReturnType<typeof fakeGitHub>>; readonly relay: Awaited<ReturnType<typeof startStandInRelay>> };

// `askRelayAgainMs` shortens how long a repository goes without a pass after none came. `app` is
// what the relay says it serves, which the server keeps for 5 minutes once it has asked. `shared`
// is another machine's GitHub and relay, which this one reviews the same pull request on.
async function start(options: { readonly askRelayAgainMs?: number; readonly app?: { readonly slug: string; readonly events: boolean; readonly pass: boolean }; readonly shared?: Shared } = {}) {
  const { askRelayAgainMs, shared } = options;
  const root = await mkdtemp(join(tmpdir(), "runnerbox-bot-test-"));
  const code = shared?.code ?? makeReviewFixture(root);
  const github = shared?.github ?? (await fakeGitHub(code));
  const relay = shared?.relay ?? (await startStandInRelay());
  if (shared === undefined) relay.script.app = options.app ?? { slug: TEST_APP.slug, events: true, pass: true };
  const provider = makeFakeProvider({ turns: [], review: REVIEW_SCRIPT });
  const prepare = async (stateDir: string) => {
    await writeGitHubSession(stateDir);
    await relay.linkTo(stateDir, { relayChecksGitHubAccess: true });
  };
  const server = await startTestServer({ provider, prepare, queue: { apiBase: github.apiBase, gitBase: code.gitBase, app: TEST_APP, reportEnvPath: "/nonexistent/report.env", timing: { ...TIMING, ...(askRelayAgainMs === undefined ? {} : { askRelayAgainMs }) } } });
  const session = async <A, E>(scopes: ReadonlyArray<AuthScope>, use: (client: Effect.Success<ReturnType<typeof openSession>>["client"]) => Effect.Effect<A, E>) => {
    const { code: pairing } = await server.createPairingCode(scopes);
    const { token } = await Effect.runPromise(pairWithCode(server.baseUrl, pairing, "app"));
    return Effect.runPromise(Effect.scoped(Effect.flatMap(openSession(server.baseUrl, token), ({ client }) => Effect.exit(use(client)))));
  };
  await session(ALL_SCOPES, (client) => client["reviews.setRepo"]({ repo: "owner/name", review: true }));
  await session(ALL_SCOPES, (client) => client["reviews.setPost"]({ repo: "owner/name", post: true }));
  const newest = async () => {
    const read = await session(["history:read"], (client) => client["reviews.read"]({ repo: "owner/name", number: 7 }));
    return Exit.isSuccess(read) ? receivedReviews(read.value).reviews[0] : undefined;
  };
  // Starts a review of pull request 7 and returns it once it says how posting went and the server
  // has let go of the pull request, which comes a moment later, so the next pass or start finds it
  // free. A start refused as still running is asked again.
  const posted = async (): Promise<Review> => {
    const start = () => session(ALL_SCOPES, (client) => client["reviews.start"]({ repo: "owner/name", number: 7 }));
    let started = await start();
    for (let tries = 0; tries < 200 && Exit.isFailure(started) && Cause.pretty(started.cause).includes("already running"); tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      started = await start();
    }
    assert.ok(Exit.isSuccess(started), Exit.isFailure(started) ? Cause.pretty(started.cause) : "");
    for (let tries = 0; tries < 200; tries += 1) {
      const read = await session(["history:read"], (client) => client["reviews.read"]({ repo: "owner/name", number: 7 }));
      const newest = Exit.isSuccess(read) ? receivedReviews(read.value).reviews[0] : undefined;
      if (newest?.id === started.value.id && newest.state === "done" && (newest.comment !== undefined || newest.commentProblem !== undefined) && !(await server.reviewing("owner/name", 7))) return newest;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error("The review never said whether it was posted.");
  };
  const consent = (on: boolean) => Effect.runPromise(server.cloudLink.setRelayChecksGitHubAccess(on));
  // What GitHub was asked to write since `from`, by whom, to which comment or status.
  const writesSince = (from: number) => github.writes().slice(from).map(({ method, path, by }) => `${by} ${method} ${path.replace(/[0-9a-f]{40}/, "<sha>").replace("/repos/owner/name/", "")}`);
  const close = async () => {
    await Promise.all([server.close(), ...(shared === undefined ? [github.close(), relay.close()] : [])]);
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  };
  return { code, github, relay, server, session, newest, posted, consent, writesSince, close };
}

test("a review posts its comment, findings and status with a bot pass for its repository, reads with the owner's sign-in, and the pass is never written down or logged", async () => {
  const log = captureLog();
  const { github, relay, server, posted, close } = await start();
  try {
    const first = await posted();
    assert.deepEqual([first.postedAs, first.botProblem, first.comment?.id], ["bot", undefined, 900]);
    // The relay was asked for one repository, with the owner's token, after it said it offers passes.
    assert.deepEqual(relay.passes.map(({ githubToken, repository }) => [githubToken, repository]), [[USER_TOKEN, "owner/name"]]);
    assert.ok(relay.asked.indexOf("GET /v1/config") < relay.asked.indexOf("POST /v1/github/pass"));
    // The first status doesn't wait for the relay, so it goes out under the owner's sign-in while
    // the pass is asked for; the comment waits for that ask, and the rest go out with the pass.
    const writes = github.writes().map(({ method, path, by }) => `${by} ${method} ${path.replace(/[0-9a-f]{40}/, "<sha>")}`);
    assert.deepEqual(writes, ["owner POST /repos/owner/name/statuses/<sha>", "bot POST /repos/owner/name/issues/7/comments", "bot POST /repos/owner/name/pulls/7/reviews", "bot POST /repos/owner/name/statuses/<sha>"]);
    assert.ok(github.reads().some(({ path }) => path === "/graphql") && github.reads().every(({ by }) => by === "owner"));

    // The next review rewrites the App's comment with the pass it already holds.
    const second = await posted();
    assert.deepEqual([second.postedAs, second.comment?.id, relay.passes.length], ["bot", 900, 1]);
    assert.equal(github.comments.size, 1);

    const pass = relay.passes[0]?.token ?? "";
    assert.ok(pass.length > 0);
    assert.ok(!(await filesUnder(server.stateDir)).includes(pass), "no file holds the pass");
    assert.ok(!log.text().includes(pass) && !log.text().includes(USER_TOKEN), "the log holds neither token");
  } finally {
    log.restore();
    await close();
  }
});

test("when the relay gives no pass, the owner's sign-in posts, the review says why, and the relay isn't asked again at once", async () => {
  const log = captureLog();
  const { github, relay, posted, close } = await start();
  try {
    relay.script.refusePass = { status: 403, error: "no_push_access" };
    const review = await posted();
    assert.equal(review.postedAs, "owner");
    assert.match(review.botProblem ?? "", /gave no bot pass for this repository \(no_push_access\), so this was posted under the owner's GitHub sign-in\.$/);
    assert.ok(github.writes().length > 0 && github.writes().every(({ by }) => by === "owner"));
    assert.match(log.text(), /Bot passes: the relay gave none \(no_push_access\)/);

    relay.script.refusePass = null;
    const again = await posted();
    assert.deepEqual([again.postedAs, again.comment?.id, relay.passes.length], ["owner", 900, 0]);
  } finally {
    log.restore();
    await close();
  }
});

test("over a flaky relay, a pull request's summary moves from the owner to the App once and never back, and a review that waits for a pass is posted as the App once one comes", async () => {
  const AGAIN_MS = 1500;
  const { github, relay, server, posted, consent, writesSince, close } = await start({ askRelayAgainMs: AGAIN_MS });
  const afterTheWait = () => new Promise((resolve) => setTimeout(resolve, AGAIN_MS + 200));
  try {
    // Without the consent, the owner posts. That's no fallback, so the review says nothing of it.
    await consent(false);
    const first = await posted();
    assert.deepEqual([first.postedAs, first.botProblem, first.comment?.id, relay.passes.length], ["owner", undefined, 900, 0]);

    // With it, the App makes a summary of its own, then the owner's goes, with the owner's token.
    await consent(true);
    let from = github.writes().length;
    const moved = await posted();
    assert.deepEqual([moved.postedAs, moved.comment?.id, moved.commentProblem], ["bot", 901, undefined]);
    assert.deepEqual(writesSince(from).filter((each) => each.includes("comments")), ["bot POST issues/7/comments", "owner DELETE issues/comments/900"]);

    // GitHub stops taking the pass: the summary is the App's, so the owner doesn't post over it, and
    // the review says it waits. The status still goes out, with the owner's token.
    github.script.refusePasses = true;
    from = github.writes().length;
    const waiting = await posted();
    assert.deepEqual([waiting.comment, waiting.commentWaits, waiting.postedAs], [undefined, true, undefined]);
    assert.match(waiting.commentProblem ?? "", /^Not posted yet: the summary on this pull request is the App's/);
    assert.match(waiting.botProblem ?? "", /GitHub refused the bot pass/);
    const sent = writesSince(from);
    assert.ok(!sent.some((each) => each.startsWith("owner") && each.includes("comments")), "the owner posts no summary");
    assert.ok(!sent.some((each) => each.includes("pulls/7/reviews")), "nor findings");
    assert.equal(sent.filter((each) => each === "owner POST statuses/<sha>").length, 2, "the status is set pending, then settled");

    // Then the relay refuses passes: still waiting, still nothing under the owner's name.
    github.script.refusePasses = false;
    relay.script.refusePass = { status: 502, error: "github_unavailable" };
    await afterTheWait();
    from = github.writes().length;
    assert.equal((await posted()).commentWaits, true);
    assert.ok(!writesSince(from).some((each) => each.includes("comments")));

    // Once a pass can be had again, the pass over open pull requests posts the newest review as the
    // App, rewriting its summary, and the status links to it.
    relay.script.refusePass = null;
    await afterTheWait();
    from = github.writes().length;
    await server.checkReviews();
    const comments = writesSince(from).filter((each) => each.includes("comments") || each.includes("statuses"));
    assert.deepEqual(comments, ["bot PATCH issues/comments/901", "bot POST statuses/<sha>"]);
    assert.deepEqual([...github.comments].map(([id, { by }]) => [id, by]), [[901, "bot"]]);
    assert.equal(github.writes().filter(({ method }) => method === "DELETE").length, 1);
  } finally {
    await close();
  }
});

test("a review of a merged pull request that waits for a bot pass is posted as the App by a later pass, though no open list has it", async () => {
  const AGAIN_MS = 1500;
  const { github, server, posted, consent, writesSince, close } = await start({ askRelayAgainMs: AGAIN_MS });
  try {
    await consent(true);
    assert.equal((await posted()).postedAs, "bot");
    // It merges, and GitHub refuses the pass for the review pressed on it then: the App's summary waits.
    github.script.merged = true;
    github.script.refusePasses = true;
    const waiting = await posted();
    assert.deepEqual([waiting.merged, waiting.commentWaits], [true, true]);
    github.script.refusePasses = false;
    await new Promise((resolve) => setTimeout(resolve, AGAIN_MS + 200));
    const from = github.writes().length;
    await server.checkReviews();
    assert.deepEqual(writesSince(from).filter((each) => each.includes("comments")), ["bot PATCH issues/comments/900"]);
    assert.match([...github.comments.values()][0]?.body ?? "", /^This review ran after the pull request merged/);
  } finally {
    await close();
  }
});

test("a merged pull request's comment stops waiting once it has waited a week, or once GitHub no longer has the pull request, and says why", async () => {
  const AGAIN_MS = 1500;
  const { github, server, posted, newest, consent, close } = await start({ askRelayAgainMs: AGAIN_MS });
  const kept = join(server.stateDir, ".server", "reviews", "owner", "name", "7.json");
  const asksForPull = () => github.asked.filter(({ path }) => path === "/repos/owner/name/pulls/7").length;
  try {
    await consent(true);
    await posted();
    github.script.merged = true;
    github.script.refusePasses = true;
    const old = await posted();
    assert.equal(old.commentWaits, true);
    // A week and a day later, still waiting: it stops, without asking GitHub.
    const file = JSON.parse(await readFile(kept, "utf8")) as { v: number; reviews: Array<Record<string, unknown>> };
    const weekAgo = new Date(Date.now() - 8 * 24 * 60 * 60_000).toISOString();
    await writeFile(kept, JSON.stringify({ ...file, reviews: file.reviews.map((each) => (each.id === old.id ? { ...each, finishedAt: weekAgo } : each)) }));
    const asked = asksForPull();
    await server.checkReviews();
    const stopped = await newest();
    assert.deepEqual([stopped?.commentWaits, asksForPull()], [undefined, asked]);
    assert.match(stopped?.commentProblem ?? "", /^Not posted: no bot pass came, or GitHub didn't take the comment, within 7 days/);

    // Another waits, and once a pass can be had GitHub says the pull request is gone: it stops, and isn't asked about again.
    assert.equal((await posted()).commentWaits, true);
    github.script.refusePasses = false;
    github.script.gone = true;
    await new Promise((resolve) => setTimeout(resolve, AGAIN_MS + 200));
    await server.checkReviews();
    const gone = await newest();
    assert.deepEqual([gone?.commentWaits, gone?.comment], [undefined, undefined]);
    assert.match(gone?.commentProblem ?? "", /^Not posted: GitHub no longer has this pull request/);
    const after = asksForPull();
    await server.checkReviews();
    assert.equal(asksForPull(), after);
  } finally {
    await close();
  }
});

test("turning the relay's GitHub access off moves the App's summary back to the owner once, a waiting review included, and turning it on moves it to the App once", async () => {
  const { github, server, newest, posted, consent, writesSince, close } = await start();
  const commentWrites = (from: number) => writesSince(from).filter((each) => each.includes("comments"));
  try {
    assert.deepEqual((await posted()).comment?.id, 900);
    github.script.refusePasses = true;
    assert.equal((await posted()).commentWaits, true);

    // Off: the waiting review is posted under the owner's sign-in at the next pass, and the App's
    // summary is deleted once. It can't be, so it stays and the review says so.
    github.script.refusePasses = false;
    github.script.refuseDeletes = true;
    await consent(false);
    let from = github.writes().length;
    await server.checkReviews();
    assert.deepEqual(commentWrites(from), ["owner POST issues/7/comments", "owner DELETE issues/comments/900"]);
    const back = await newest();
    assert.deepEqual([back?.postedAs, back?.comment?.id, back?.commentWaits], ["owner", 901, undefined]);
    assert.match(back?.commentProblem ?? "", /The earlier summary, posted as the App, couldn't be deleted/);

    // The next review rewrites the owner's summary and doesn't try the delete again.
    from = github.writes().length;
    const owner = await posted();
    assert.deepEqual([owner.postedAs, owner.comment?.id, owner.commentProblem], ["owner", 901, undefined]);
    assert.deepEqual(commentWrites(from), ["owner PATCH issues/comments/901"]);

    // On again: the App makes a new summary and the owner's goes, once; the next review rewrites it.
    github.script.refuseDeletes = false;
    await consent(true);
    from = github.writes().length;
    assert.deepEqual([(await posted()).postedAs, (await posted()).comment?.id], ["bot", 902]);
    assert.deepEqual(commentWrites(from), ["bot POST issues/7/comments", "owner DELETE issues/comments/901", "bot PATCH issues/comments/902"]);
  } finally {
    await close();
  }
});

test("a pass GitHub refuses on a pull request without a summary yet is dropped and the owner posts, and an old summary that can't be deleted is left and said", async () => {
  const { github, relay, session, posted, consent, writesSince, close } = await start();
  try {
    // With the status off, the summary is the first write made with the pass.
    await session(ALL_SCOPES, (client) => client["reviews.setRules"]({ rules: { ...DEFAULT_REVIEW_RULES, status: false } }));
    github.script.refusePasses = true;
    const refused = await posted();
    assert.deepEqual([refused.postedAs, refused.comment?.id], ["owner", 900]);
    assert.match(refused.botProblem ?? "", /^GitHub refused the bot pass the linked relay gave for this repository/);
    assert.deepEqual(writesSince(0).filter((each) => each.includes("comments")), ["bot POST issues/7/comments", "owner POST issues/7/comments"]);
    assert.equal(relay.passes.length, 1);

    // A new pass after the consent is given again; the owner's summary can't be deleted, so the App's
    // is posted anyway and the review says the old one remains. The next review doesn't try again.
    github.script.refusePasses = false;
    github.script.refuseDeletes = true;
    await consent(false);
    assert.equal((await posted()).postedAs, "owner");
    await consent(true);
    const moved = await posted();
    assert.deepEqual([moved.postedAs, moved.comment?.id], ["bot", 901]);
    assert.match(moved.commentProblem ?? "", /The earlier summary, under the owner's name, couldn't be deleted/);
    const next = await posted();
    assert.deepEqual([next.postedAs, next.comment?.id, next.commentProblem], ["bot", 901, undefined]);
    assert.equal(github.writes().filter(({ method }) => method === "DELETE").length, 1);
  } finally {
    await close();
  }
});

test("a relay answer too large to read gives no pass, and the owner posts", async () => {
  const { github, relay, posted, close } = await start();
  try {
    relay.script.passExtra = { padding: "x".repeat(20_000) };
    const review = await posted();
    assert.equal(review.postedAs, "owner");
    assert.match(review.botProblem ?? "", /\(answer_too_large\)/);
    assert.ok(github.writes().every(({ by }) => by === "owner"));
  } finally {
    await close();
  }
});

test("a relay offering passes for another App never gets the token for one, and the owner posts with nothing to say", async () => {
  const { github, relay, posted, close } = await start({ app: { slug: "another-app", events: true, pass: true } });
  try {
    const review = await posted();
    assert.deepEqual([review.postedAs, review.botProblem], ["owner", undefined]);
    assert.ok(!relay.asked.includes("POST /v1/github/pass") && relay.passes.length === 0);
    assert.ok(github.writes().every(({ by }) => by === "owner"));
  } finally {
    await close();
  }
});

test("the App's summary is the one rewritten after more reviews waited for a pass than a pull request keeps, and the owner never posts beside it", async () => {
  const AGAIN_MS = 1500;
  const { github, server, posted, writesSince, close } = await start({ askRelayAgainMs: AGAIN_MS });
  try {
    assert.equal((await posted()).comment?.id, 900);
    github.script.refusePasses = true;
    for (let each = 0; each < 21; each += 1) assert.equal((await posted()).commentWaits, true);
    assert.ok(!github.writes().some(({ by, path }) => by === "owner" && path.includes("/comments")), "the owner never posts a summary");

    github.script.refusePasses = false;
    await new Promise((resolve) => setTimeout(resolve, AGAIN_MS + 200));
    const from = github.writes().length;
    await server.checkReviews();
    // The findings the first review left on the lines aren't left again.
    assert.deepEqual(writesSince(from).filter((each) => each.includes("comments") || each.includes("pulls/7/reviews")), ["bot PATCH issues/comments/900"]);
    assert.deepEqual([...github.comments.keys()], [900]);
  } finally {
    await close();
  }
});

test("two machines posting as the App on one pull request each keep their own summary, even when one's answer was lost while the other posted", async () => {
  const first = await start();
  const second = await start({ shared: first });
  const { github } = first;
  try {
    // The first machine's summary is made, but its answer is lost; the second makes its own just after.
    github.script.loseComments = true;
    assert.deepEqual((await first.posted()).comment, undefined);
    github.script.loseComments = false;
    assert.equal((await second.posted()).comment?.id, 901);
    // Copies of the first's marker aren't taken for it either: one under someone else's name, and
    // one made inside the window as the App, as anyone with push access can with a pass of their own.
    const copied = github.comments.get(900)?.body ?? "";
    github.comments.set(950, { by: "owner", at: new Date().toISOString(), body: copied });
    github.comments.set(951, { by: "bot", at: new Date().toISOString(), body: copied });

    // Each finds and rewrites its own: the first by its marker among the App's comments, never the
    // newer one the other machine made as the same bot user.
    const from = github.writes().length;
    assert.equal((await first.posted()).comment?.id, 900);
    assert.equal((await second.posted()).comment?.id, 901);
    assert.deepEqual(first.writesSince(from).filter((each) => each.includes("comments")), ["bot PATCH issues/comments/900", "bot PATCH issues/comments/901"]);
    assert.deepEqual([...github.comments.keys()].toSorted(), [900, 901, 950, 951]);
    assert.equal(github.comments.get(951)?.body, copied);
  } finally {
    await second.close();
    await first.close();
  }
});

test("a review waiting for a pass on a repository whose posting is turned off stops waiting and says posting is off", async () => {
  const { github, server, session, newest, posted, close } = await start();
  try {
    assert.equal((await posted()).comment?.id, 900);
    github.script.refusePasses = true;
    assert.equal((await posted()).commentWaits, true);
    await session(ALL_SCOPES, (client) => client["reviews.setPost"]({ repo: "owner/name", post: false }));
    await server.checkReviews();
    const off = await newest();
    assert.deepEqual([off?.commentWaits, off?.comment, off?.botProblem], [undefined, undefined, undefined]);
    assert.match(off?.commentProblem ?? "", /^Not posted: posting on GitHub was turned off for this repository/);
  } finally {
    await close();
  }
});

test("a local model's review waiting for a pass stops waiting once the owner turns its posting off, and says so", async () => {
  const model = await startFakeModelServer({ dialect: "ollama", answerFor: (body) => localReviewAnswer(body) ?? [{ text: "Nothing more." }] });
  const { github, server, session, newest, posted, close } = await start();
  try {
    assert.equal((await posted()).comment?.id, 900);
    const local = await session(ALL_SCOPES, (client) => client["providers.save"]({ driver: "local", label: "Workstation", model: null, local: { url: model.url, kind: "ollama", model: "example-model", contextSize: 32_768, lan: false } }));
    assert.ok(Exit.isSuccess(local));
    await session(ALL_SCOPES, (client) => client["reviews.setAccount"]({ accountId: local.value.id }));
    await session(ALL_SCOPES, (client) => client["reviews.setLocalPosting"]({ post: true }));
    github.script.refusePasses = true;
    const waiting = await posted();
    assert.deepEqual([waiting.local?.model, waiting.commentWaits], ["example-model", true]);
    await session(ALL_SCOPES, (client) => client["reviews.setLocalPosting"]({ post: false }));
    github.script.refusePasses = false;
    await server.checkReviews();
    const off = await newest();
    assert.deepEqual([off?.commentWaits, off?.comment], [undefined, undefined]);
    assert.match(off?.commentProblem ?? "", /^Not posted: posting on GitHub was turned off for this local model's reviews/);
  } finally {
    await close();
    await model.close();
  }
});

// The record of pull request 7's summary in a server's state directory, as JSON.
const recordOf = (stateDir: string) => join(stateDir, ".server", "review-summaries", "owner", "name", "7.json");

test("a summary whose answer was lost is found past the first page of comments changed since, by when each was made, and given up for good a week on", async () => {
  const { github, server, posted, writesSince, close } = await start();
  try {
    github.script.loseComments = true;
    assert.equal((await posted()).comment, undefined);
    github.script.loseComments = false;
    // 150 comments made long before, all edited since: GitHub lists them first, so the lost one is
    // on the second page.
    for (let id = 100; id < 250; id += 1) github.comments.set(id, { by: "owner", at: "2020-01-01T00:00:00Z", body: "earlier", changed: new Date().toISOString() });
    let from = github.writes().length;
    assert.equal((await posted()).comment?.id, 900);
    assert.deepEqual(writesSince(from).filter((each) => each.includes("comments")), ["bot PATCH issues/comments/900"]);
    assert.ok(github.asked.some(({ path }) => path.includes("/issues/7/comments?") && path.includes("&page=2")));

    // With the summary deleted, another new one's answer is lost, and its record says it was asked for
    // a week and a minute ago: it isn't looked for any more, so another new summary is made.
    github.comments.delete(900);
    github.script.loseComments = true;
    assert.equal((await posted()).comment, undefined);
    github.script.loseComments = false;
    const record = JSON.parse(await readFile(recordOf(server.stateDir), "utf8"));
    await writeFile(recordOf(server.stateDir), JSON.stringify({ ...record, making: { ...record.making, since: new Date(Date.now() - 7 * 24 * 60 * 60_000 - 60_000).toISOString() } }));
    const lookups = github.asked.filter(({ path }) => path.includes("/issues/7/comments?")).length;
    from = github.writes().length;
    assert.equal((await posted()).comment?.id, 902);
    assert.deepEqual(writesSince(from).filter((each) => each.includes("comments")), ["bot PATCH issues/comments/900", "bot POST issues/7/comments"]);
    assert.equal(github.asked.filter(({ path }) => path.includes("/issues/7/comments?")).length, lookups);
  } finally {
    await close();
  }
});

test("a record of a pull request's summary from a newer server is left alone, and no summary or findings are posted beside it", async () => {
  const { github, server, posted, writesSince, close } = await start();
  try {
    assert.equal((await posted()).comment?.id, 900);
    const newer = JSON.stringify({ v: 2, something: "this server can't read" });
    await writeFile(recordOf(server.stateDir), newer);
    const from = github.writes().length;
    const review = await posted();
    assert.deepEqual([review.comment, review.postedAs], [undefined, undefined]);
    assert.match(review.commentProblem ?? "", /^Not posted: this machine's record of the pull request's summary was written by a newer RunnerBox/);
    const sent = writesSince(from);
    assert.ok(!sent.some((each) => each.includes("comments") || each.includes("pulls/7/reviews")), "no comment or finding is posted");
    assert.ok(sent.some((each) => each.includes("statuses")), "the status still goes out");
    assert.equal(await readFile(recordOf(server.stateDir), "utf8"), newer);
  } finally {
    await close();
  }
});
