import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { ISSUES_FORBIDDEN, ISSUES_LIMITED, ISSUES_UNANSWERED, readPullIssues } from "./pullIssues.ts";

type Answer = { readonly status: number; readonly body: unknown; readonly headers?: Record<string, string> };
// A stand-in for GitHub's GraphQL endpoint: `answer` gets the variables asked and gives the reply.
async function answering(answer: (variables: Record<string, unknown>) => Answer) {
  const server = createServer((request, response) => {
    let text = "";
    request.on("data", (chunk) => (text += chunk));
    request.on("end", () => {
      const { status, body, headers = {} } = answer((JSON.parse(text) as { variables: Record<string, unknown> }).variables);
      response.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  return { apiBase: `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`, close: () => new Promise((resolve) => server.close(resolve)) };
}
const read = async (answer: (variables: Record<string, unknown>) => Answer, description = "") => {
  const github = await answering(answer);
  try {
    return await readPullIssues(github.apiBase, { repo: "owner/name", number: 7, description }, "token");
  } finally {
    await github.close();
  }
};

const issue = (number: number, body = "Asked.", repoId = 1) => ({ number, title: `Issue ${number}`, state: "OPEN", body, repository: { databaseId: repoId } });
const answered = (nodes: ReadonlyArray<unknown>, extra: Record<string, unknown> = {}, errors?: ReadonlyArray<unknown>): Answer => ({ status: 200, body: { data: { repository: { databaseId: 1, pullRequest: { closingIssuesReferences: { nodes } }, ...extra } }, ...(errors === undefined ? {} : { errors }) } });

test("at most three issues are read, and a long one is cut to its first 6,000 characters on a whole character, saying so", async () => {
  const long = await read(() => answered([issue(1, `${"x".repeat(5_999)}😀 and more`), { ...issue(2), title: "t".repeat(201) }, issue(3), issue(4)]));
  assert.deepEqual(long.issues.map(({ number, titleCut }) => [number, titleCut]), [[1, false], [2, true], [3, false]]);
  assert.deepEqual([long.issues[0]?.text.length, long.issues[0]?.text.isWellFormed(), long.issues[0]?.cut, long.issues[1]?.cut], [6_000, true, { kept: 6_000, of: 6_010 }, null]);
});

test("numbers the description names that are pull requests don't use up the places issues are read into", async () => {
  const pulls = [11, 12, 13];
  const got = await read(
    (variables) => answered([], Object.fromEntries(["i0", "i1", "i2", "i3", "i4", "i5"].filter((alias) => alias in variables).map((alias) => [alias, pulls.includes(Number(variables[alias])) ? null : issue(Number(variables[alias]))]))),
    "Part of #11. Part of #12. Part of #13. Part of #14. Part of #15.",
  );
  assert.equal(got.problem, null);
  assert.deepEqual(got.issues.map(({ number, relation }) => [number, relation]), [[14, "part-of"], [15, "part-of"]]);
});

test("without the permission, over the rate limit, or without an answer, no issue is read and the review is told which", async () => {
  for (const [answer, problem] of [
    [{ status: 403, body: { message: "Resource not accessible by integration" } }, ISSUES_FORBIDDEN],
    [{ status: 403, body: { message: "API rate limit exceeded for user." } }, ISSUES_LIMITED],
    [{ status: 403, body: {}, headers: { "retry-after": "60" } }, ISSUES_LIMITED],
    [{ status: 200, body: { data: null, errors: [{ type: "RATE_LIMITED" }] } }, ISSUES_LIMITED],
    [{ status: 502, body: {} }, ISSUES_UNANSWERED],
    [{ status: 200, body: { data: null, errors: [{ type: "INTERNAL" }] } }, ISSUES_UNANSWERED],
  ] as const) {
    assert.deepEqual(await read(() => answer), { issues: [], problem });
  }
});

test("one issue that can't be read is named and the rest are still read, and a reference GitHub forbids is another repository's while any here is read", async () => {
  const one = await read(() => answered([issue(3)], { i0: null, i1: null }, [{ type: "SERVICE_UNAVAILABLE", path: ["repository", "i0"] }, { type: "NOT_FOUND", path: ["repository", "i1"] }]), "Part of #4. Part of #8.");
  assert.deepEqual([one.issues.map(({ number }) => number), one.problem], [[3], "Couldn't read #4, so the review ran without it."]);
  const elsewhere = await read(() => answered([issue(3), null], {}, [{ type: "FORBIDDEN", path: ["repository", "pullRequest", "closingIssuesReferences", "nodes", 1] }]));
  assert.deepEqual([elsewhere.issues.map(({ number }) => number), elsewhere.problem], [[3], null]);
  const none = await read(() => ({ status: 200, body: { data: { repository: { databaseId: 1, pullRequest: { closingIssuesReferences: null } } }, errors: [{ type: "FORBIDDEN", path: ["repository", "pullRequest", "closingIssuesReferences"] }] } }));
  assert.deepEqual(none, { issues: [], problem: ISSUES_FORBIDDEN });
});
