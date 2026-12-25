import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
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
// A CLI slow to stop: it ignores SIGTERM, and says its pid once it does.
if (key === "sk-ant-hang-0000") {
  process.on("SIGTERM", () => {});
  require("node:fs").writeFileSync(require("node:path").join(process.env.HOME, "hang.pid"), String(process.pid));
  setInterval(() => {}, 1000);
}
// A CLI that stops on SIGTERM, leaving a child in a group of its own that holds its output open.
if (key === "sk-ant-holder-0000") {
  const child = require("node:child_process").spawn(process.execPath, ["-e", \`process.on("SIGTERM", () => {}); require("node:fs").writeFileSync(\${JSON.stringify(require("node:path").join(process.env.HOME, "holder.pid"))}, String(process.pid)); setInterval(() => {}, 1000);\`], { stdio: ["ignore", "inherit", "inherit"], detached: true });
  child.unref();
  setInterval(() => {}, 1000);
}
// A CLI that stops on SIGTERM, leaving a child in its group that ignores it and holds none of its pipes.
if (key === "sk-ant-orphan-0000") {
  const child = require("node:child_process").spawn(process.execPath, ["-e", \`process.on("SIGTERM", () => {}); require("node:fs").writeFileSync(\${JSON.stringify(require("node:path").join(process.env.HOME, "orphan.pid"))}, String(process.pid)); setInterval(() => {}, 1000);\`], { stdio: "ignore" });
  child.unref();
  setInterval(() => {}, 1000);
}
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
  // A limit a retry got past, then a failure of the turn's own.
  if (key === "sk-ant-recovered-0000") {
    console.log(JSON.stringify({ type: "assistant", parent_tool_use_id: null, error: "rate_limit", message: { content: [{ type: "text", text: "You've hit your limit" }] } }));
    console.log(JSON.stringify({ type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "text", text: "Reading the change." }] } }));
    console.log(JSON.stringify({ type: "result", subtype: "error_during_execution", is_error: true }));
    process.exit(1);
  }
  // What Claude Code 2.1.357 wrote for a subscription whose plan had lapsed, as captured.
  if ((process.env.CLAUDE_CONFIG_DIR ?? "").endsWith("lapsed")) {
    const text = "Claude Code can't use your Claude subscription, usually because your plan has ended or a payment is past due";
    console.log(JSON.stringify({ type: "assistant", parent_tool_use_id: null, error: "oauth_org_not_allowed", api_error_status: 403, message: { content: [{ type: "text", text }] } }));
    console.log(JSON.stringify({ type: "result", subtype: "success", is_error: true, terminal_reason: "api_error", api_error_status: 403, result: text }));
    process.exit(1);
  }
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

const withAdapter = <A, E>(use: (adapter: ProviderAdapter["Service"]) => Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    return yield* use(yield* ProviderAdapter);
  }).pipe(
    Effect.provide(ClaudeAdapter.layer.pipe(Layer.provide(ServerPaths.layer(dir)), Layer.provideMerge(NodeServices.layer))),
    Effect.scoped,
    Effect.runPromise,
  );
const runTurn = (adapter: ProviderAdapter["Service"], account: TurnAccount) =>
  adapter.runTurn({ systemPrompt: "prompt", prompt: "Why?", images: [], mcp: { url: "http://127.0.0.1:9/mcp", token: "rbx_turn" }, reproduce: false, propose: true, review: false, effort: null, account });
const turn = (account: TurnAccount) => withAdapter((adapter) => Stream.runCollect(runTurn(adapter, account)));

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
// Whether `pid` is gone within a second: a killed process lingers until it's reaped.
const gone = async (pid: number) => {
  for (let tries = 0; tries < 40 && alive(pid); tries += 1) await new Promise((resolve) => setTimeout(resolve, 25));
  return !alive(pid);
};

// Stops a turn as `key`'s stand-in, once it has written `pidFile`, and returns the pid in it.
const stopOnce = (key: string, pidFile: string) =>
  withAdapter((adapter) =>
    Effect.gen(function* () {
      const running = yield* runTurn(adapter, { label: "Claude", model: null, apiKey: key, home: null }).pipe(Stream.runDrain, Effect.forkChild);
      const started = yield* Effect.promise(async () => {
        for (;;) {
          const text = await readFile(pidFile, "utf8").catch(() => "");
          if (text !== "") return Number(text);
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
      });
      yield* Fiber.interrupt(running);
      return started;
    }),
  );

for (const [name, key, file] of [
  ["claude, killing it once it has had a moment to stop", "sk-ant-hang-0000", "hang.pid"],
  ["what claude started, though claude itself stops at once", "sk-ant-orphan-0000", "orphan.pid"],
] as const) {
  test(`stopping a turn ends ${name}, before the stop returns`, async () => {
    const pid = await stopOnce(key, join(dir, file));
    try {
      assert.ok(await gone(pid));
    } finally {
      if (alive(pid)) process.kill(pid, "SIGKILL");
    }
  });
}

// Only the CLI's own group is ended, so a process outside it is left, but it never holds the stop up.
test("stopping a turn returns in a bounded time though something outside claude's group holds its output open", async () => {
  const started = Date.now();
  const pid = await stopOnce("sk-ant-holder-0000", join(dir, "holder.pid"));
  try {
    assert.ok(Date.now() - started < 8_000, `the stop took ${Date.now() - started} ms`);
  } finally {
    if (alive(pid)) process.kill(pid, "SIGKILL");
  }
});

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

test("a turn the account can't run says which way it's the account's, with when a usage limit resets, and any other failure doesn't", async () => {
  const failure = (account: Partial<TurnAccount>) => turn({ label: "Claude", model: null, apiKey: null, home: null, ...account }).then(() => assert.fail("The turn ran."), (error: unknown) => error);
  const kindOf = async (account: Partial<TurnAccount>) => {
    const error = await failure(account);
    assert.ok(error instanceof ProviderError);
    return error.account;
  };
  const lapsed = join(dir, "lapsed");
  await mkdir(lapsed, { mode: 0o700 });
  const refused = await failure({ home: lapsed });
  assert.ok(refused instanceof ProviderError);
  assert.deepEqual(refused.account, { kind: "refused", resetsAt: null });
  assert.match(refused.message, /plan has ended or a payment is past due/);
  assert.deepEqual(await kindOf({ apiKey: "sk-ant-billing-0000" }), { kind: "no_credit", resetsAt: null });
  assert.deepEqual(await kindOf({ apiKey: "sk-ant-refused-0000" }), { kind: "key_refused", resetsAt: null });
  assert.deepEqual(await kindOf({ apiKey: "sk-ant-limit-0000" }), { kind: "limit", resetsAt: 1_900_000_000_000 });
  assert.equal(await kindOf({ apiKey: "sk-ant-overloaded-0000" }), undefined);
  assert.equal(await kindOf({ apiKey: "sk-ant-recovered-0000" }), undefined);
});
