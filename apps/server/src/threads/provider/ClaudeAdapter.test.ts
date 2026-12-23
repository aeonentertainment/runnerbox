import assert from "node:assert/strict";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as ServerPaths from "../../config/ServerPaths.ts";
import * as ClaudeAdapter from "./ClaudeAdapter.ts";
import { ProviderAdapter, ProviderError, type TurnAccount } from "./ProviderAdapter.ts";

// The real adapter against a stand-in `claude` that says which key it was started with, and
// answers as the CLI does when the API refuses one. No network, no real key.
const FAKE_CLAUDE = `#!/usr/bin/env node
const key = process.env.ANTHROPIC_API_KEY;
if (process.argv[2] === "auth") { console.log(JSON.stringify({ loggedIn: true })); process.exit(0); }
process.stdin.resume();
process.stdin.on("end", () => {
  // As Claude Code answers when the account can't be used: the API error's kind on its message, then the result.
  const accountError = (kind, text) => {
    console.log(JSON.stringify({ type: "assistant", parent_tool_use_id: null, error: kind, message: { content: [{ type: "text", text }] } }));
    console.log(JSON.stringify({ type: "result", subtype: "success", is_error: true, result: text }));
    process.exit(1);
  };
  if (key === "sk-ant-billing-0000") accountError("billing_error", "Claude Code can't use your Claude subscription, usually because your plan has ended or a payment is past due · Pay or renew at https://claude.ai/settings/billing (if you just paid, try again shortly)");
  if (key === "sk-ant-limit-0000") {
    console.log(JSON.stringify({ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: 1900000000, rateLimitType: "five_hour" } }));
    accountError("rate_limit", "You've hit your limit");
  }
  if (key === "sk-ant-overloaded-0000") accountError("overloaded", "API Error: Overloaded");
  if (key === "sk-ant-refused-0000") {
    console.log(JSON.stringify({ type: "result", subtype: "success", is_error: true, result: "Invalid API key · Fix external API key" }));
    process.exit(1);
  }
  console.log(JSON.stringify({ type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "text", text: "key=" + (key ?? "none") }] } }));
  console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, total_cost_usd: 0 }));
});
`;

let dir: string;
const saved = { PATH: process.env.PATH, HOME: process.env.HOME, ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY };
before(async () => {
  dir = await mkdtemp(join(tmpdir(), "rbx-claude-"));
  await writeFile(join(dir, "claude"), FAKE_CLAUDE);
  await chmod(join(dir, "claude"), 0o755);
  process.env.PATH = `${dir}:${saved.PATH}`;
  // Nothing from the real home directory, such as an installed `claude`, is found.
  process.env.HOME = dir;
  // A key in the server's own environment, which no turn may use.
  process.env.ANTHROPIC_API_KEY = "sk-ant-ambient-9999";
});
after(async () => {
  Object.assign(process.env, saved);
  await rm(dir, { recursive: true, force: true });
});

const turn = (account: TurnAccount) =>
  Effect.gen(function* () {
    const adapter = yield* ProviderAdapter;
    return yield* adapter.runTurn({ systemPrompt: "prompt", prompt: "Why?", images: [], mcp: { url: "http://127.0.0.1:9/mcp", token: "rbx_turn" }, reproduce: false, propose: true, review: false, effort: null, account }).pipe(Stream.runCollect);
  }).pipe(
    Effect.provide(ClaudeAdapter.layer.pipe(Layer.provide(ServerPaths.layer(dir)), Layer.provideMerge(NodeServices.layer))),
    Effect.scoped,
    Effect.runPromise,
  );

test("a turn's account key reaches claude, and the server's own key never does", async () => {
  const subscription = [...(await turn({ label: "Claude, subscription", model: null, apiKey: null, home: null }))];
  assert.deepEqual(subscription.find((event) => event._tag === "Text"), { _tag: "Text", text: "key=none" });
  const api = [...(await turn({ label: "Claude, API", model: null, apiKey: "sk-ant-example-1234", home: null }))];
  assert.deepEqual(api.find((event) => event._tag === "Text"), { _tag: "Text", text: "key=sk-ant-example-1234" });
});

test("a key the API refuses fails the turn with a message that says what to do", async () => {
  await assert.rejects(turn({ label: "Claude, work key", model: null, apiKey: "sk-ant-refused-0000", home: null }), (error: Error) =>
    /The API key for "Claude, work key" was refused\. Replace it in Settings, Providers\./.test(error.message),
  );
});

test("a turn the account can't run says it's the account's, with when a usage limit resets, and any other API error doesn't", async () => {
  const failure = (apiKey: string) => turn({ label: "Claude", model: null, apiKey, home: null }).then(() => assert.fail("The turn ran."), (error: unknown) => error);
  const plan = await failure("sk-ant-billing-0000");
  assert.ok(plan instanceof ProviderError);
  assert.deepEqual(plan.account, { kind: "plan", resetsAt: null });
  assert.match(plan.message, /plan has ended or a payment is past due/);
  assert.deepEqual(((await failure("sk-ant-limit-0000")) as ProviderError).account, { kind: "limit", resetsAt: 1_900_000_000_000 });
  assert.equal(((await failure("sk-ant-overloaded-0000")) as ProviderError).account, undefined);
});
