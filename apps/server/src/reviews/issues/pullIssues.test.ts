import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { ISSUES_FORBIDDEN, ISSUES_UNANSWERED, readPullIssues } from "./pullIssues.ts";

// A stand-in for GitHub's GraphQL endpoint that gives `answer` its status and body.
async function answering(answer: () => { readonly status: number; readonly body: unknown }) {
  const server = createServer((_, response) => {
    const { status, body } = answer();
    response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  return { apiBase: `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`, close: () => new Promise((resolve) => server.close(resolve)) };
}

const pull = { repo: "owner/name", number: 7, description: "" };
const issue = (number: number, body = "Asked.") => ({ number, title: `Issue ${number}`, state: "OPEN", body, repository: { databaseId: 1 } });
const closing = (nodes: ReadonlyArray<unknown>) => ({ status: 200, body: { data: { repository: { databaseId: 1, pullRequest: { closingIssuesReferences: { nodes } } } } } });

test("at most three issues are read, and a long one is cut to its first 6,000 characters, saying so", async () => {
  const github = await answering(() => closing([issue(1, "x".repeat(9_000)), issue(2), issue(3), issue(4)]));
  try {
    const read = await readPullIssues(github.apiBase, pull, "token");
    assert.deepEqual(read.issues.map(({ number }) => number), [1, 2, 3]);
    assert.deepEqual([read.issues[0]?.text.length, read.issues[0]?.cut, read.issues[1]?.cut], [6_000, { kept: 6_000, of: 9_000 }, null]);
  } finally {
    await github.close();
  }
});

test("without the permission, or without an answer, no issue is read and the review is told why", async () => {
  for (const [answer, problem] of [
    [{ status: 403, body: {} }, ISSUES_FORBIDDEN],
    [{ status: 502, body: {} }, ISSUES_UNANSWERED],
    [{ status: 200, body: { data: null, errors: [{ type: "INTERNAL" }] } }, ISSUES_UNANSWERED],
  ] as const) {
    const github = await answering(() => answer);
    try {
      assert.deepEqual(await readPullIssues(github.apiBase, pull, "token"), { issues: [], problem });
    } finally {
      await github.close();
    }
  }
});
