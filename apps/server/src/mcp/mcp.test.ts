import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { issueTicket, pairWithCode } from "@runnerbox/client-runtime";
import * as Effect from "effect/Effect";
import { mcpSession as mcpClient } from "../testing/mcpClient.ts";
import { startTestServer } from "../testing/testServer.ts";

let server: Awaited<ReturnType<typeof startTestServer>>;
before(async () => {
  server = await startTestServer();
});
after(() => server.close());

const mcpSession = (token: string) => mcpClient(`${server.baseUrl}/mcp`, token);

test("an agent's token sees read-only tools, can't use the reproduce shell, propose or hand in a review, and reads the same inbox the app does", async () => {
  const { init, request } = await mcpSession(await server.mintMcpToken());
  assert.equal(init.status, 200);
  const { body: listed } = await request("tools/list");
  const tools: { name: string; annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean } }[] = listed.result.tools;
  assert.ok(tools.length >= 10);
  assert.deepEqual(
    tools.filter((tool) => tool.annotations?.readOnlyHint !== true || tool.annotations?.destructiveHint !== false).map((tool) => tool.name),
    ["repro_exec", "propose_change", "submit_review"],
  );
  const { body: proposed } = await request("tools/call", { name: "propose_change", arguments: { install: "example", changes: [{ path: "runners.linux.slots", to: 2 }], reason: "More jobs at once." } });
  assert.equal(proposed.result.isError, true);
  assert.match(proposed.result.content[0].text, /Only a thread's turn can propose/);
  const { body: shell } = await request("tools/call", { name: "repro_exec", arguments: { command: "id" } });
  assert.equal(shell.result.isError, true);
  assert.match(shell.result.content[0].text, /can't run commands/);
  const { body: called } = await request("tools/call", { name: "ci_inbox", arguments: { days: 7 } });
  const inbox = called.result.structuredContent ?? JSON.parse(called.result.content[0].text);
  assert.match(inbox.summary.headline, /need/);
  assert.ok(inbox.items.some((item: { kind: string; verdict: string | null }) => item.kind === "failure" && item.verdict === "infra"));
});

test("/mcp takes only agent tokens, and an agent token can't open the app's socket", async () => {
  const { code } = await server.createPairingCode(["history:read", "runners:read"]);
  const app = await Effect.runPromise(pairWithCode(server.baseUrl, code, "app"));
  assert.equal((await mcpSession(app.token)).init.status, 401);
  assert.equal((await mcpSession("rbx_not-a-token")).init.status, 401);
  const refused = await Effect.runPromise(Effect.flip(issueTicket(server.baseUrl, await server.mintMcpToken())));
  assert.equal(refused.reason, "unauthorized");
});

test("the agent reads a job's container readings and the sentence about them", async () => {
  const { request } = await mcpSession(await server.mintMcpToken());
  const call = async (name: string, args: object) => {
    const { body } = await request("tools/call", { name, arguments: args });
    return body.result.structuredContent ?? JSON.parse(body.result.content[0].text);
  };
  const runs: { jobId: number; conclusion: string; verdict: string | null }[] = await call("list_runs", { repo: "owner/name", days: 1, limit: 500 });
  // The fixtures' test job whose container was killed for memory 40 minutes ago.
  const killed = runs.find((run) => run.conclusion === "failure" && run.verdict === "infra")!;
  const resources = await call("job_resources", { repo: "owner/name", jobId: killed.jobId });
  assert.equal(resources.coverage, "sampled");
  assert.ok(resources.points.length >= 15);
  assert.deepEqual(resources.limits, { memoryMiB: 3686, cpus: 4 });
  assert.deepEqual(resources.sentence, {
    case: "stopped_for_memory",
    text: "The container was stopped for using too much memory during Test, at its 3.6 GB limit.",
    step: "Test",
    advice: "Raise this kind's memory limit, or make the Test step use less.",
  });
});

test("an agent reads whether the machine is ready for runnerbox, step by step, without running any fix", async () => {
  const { request } = await mcpSession(await server.mintMcpToken());
  const { body } = await request("tools/call", { name: "setup_check", arguments: {} });
  const report = body.result.structuredContent ?? JSON.parse(body.result.content[0].text);
  assert.deepEqual(report.steps.map((step: { id: string }) => step.id), ["machine", "network", "vm-tools", "updates", "runnerbox"]);
  assert.equal(typeof report.ready, "boolean");
});

test("an agent reads who uses the machine's CPU, in cores", async () => {
  const { request } = await mcpSession(await server.mintMcpToken());
  const { body } = await request("tools/call", { name: "cpu_use", arguments: {} });
  const users = body.result.structuredContent?.result ?? body.result.structuredContent ?? JSON.parse(body.result.content[0].text);
  assert.ok(Array.isArray(users) && users.every((user: { cores: number }) => user.cores >= 0));
});
