import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { openSession, pairWithCode } from "@runnerbox/client-runtime";
import { ALL_SCOPES, type ThreadEvent } from "@runnerbox/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { makeFakeProvider } from "../testing/FakeProvider.ts";
import { startFakeModelServer } from "../testing/fakeModelServer.ts";
import { startTestServer } from "../testing/testServer.ts";
import { PROPOSE_TOOL_NAME, READ_ONLY_TOOL_NAMES } from "./provider/runnerboxTools.ts";

type Server = Awaited<ReturnType<typeof startTestServer>>;
const KEY = "lm-example-0000000000-e5f6";
type Model = Awaited<ReturnType<typeof startFakeModelServer>>;
type Client = Effect.Success<ReturnType<typeof openSession>>["client"];

const withClient = async <A, E>(server: Server, use: (client: Client) => Effect.Effect<A, E>) => {
  const { code } = await server.createPairingCode(ALL_SCOPES);
  const { token } = await Effect.runPromise(pairWithCode(server.baseUrl, code, "app"));
  return Effect.runPromise(Effect.scoped(Effect.flatMap(openSession(server.baseUrl, token), ({ client }) => use(client))));
};

const withLocal = async <A>(model: Parameters<typeof startFakeModelServer>[0], use: (server: Server, fake: Model) => Promise<A>) => {
  const fake = await startFakeModelServer(model);
  const server = await startTestServer();
  try {
    return await use(server, fake);
  } finally {
    await server.close();
    await fake.close();
  }
};

const saveLocal = (client: Client, fake: Model, kind: "ollama" | "llamacpp" | "lmstudio", model = "example-model") =>
  client["providers.save"]({ driver: "local", label: "Workstation", model: null, local: { url: fake.url, kind, model, contextSize: 32_768, lan: false } });

// Starts one turn on a new thread of the first inbox item, as the local account, and collects it.
// `during` runs once the turn has started.
const oneTurn = <E = never>(client: Client, accountId: string, during?: (threadId: string) => Effect.Effect<void, E>) =>
  Effect.gen(function* () {
    const [item] = (yield* client["inbox.list"]({ days: 14 })).items;
    const thread = yield* client["threads.create"]({ subject: { _tag: "inbox", itemId: item!.id }, days: 14 });
    const subscribed = yield* Deferred.make<void>();
    const watching = yield* client["threads.subscribe"]({ id: thread.id }).pipe(
      Stream.tap(() => Deferred.succeed(subscribed, undefined)),
      Stream.takeUntil((event) => event._tag === "TurnEnded"),
      Stream.runCollect,
      Effect.forkChild,
    );
    yield* Deferred.await(subscribed);
    yield* client["threads.startTurn"]({ id: thread.id, text: "Is this really the machine?", accountId });
    if (during) yield* during(thread.id);
    return [...(yield* Fiber.join(watching))];
  });

const ended = (events: ReadonlyArray<ThreadEvent>) => {
  const last = events.at(-1);
  return last?._tag === "TurnEnded" ? [last.outcome, last.message] : null;
};
// What a test reads of a chat request, in either dialect.
const ChatBody = Schema.Struct({
  model: Schema.String,
  messages: Schema.Array(Schema.Struct({ role: Schema.String, content: Schema.Unknown })),
  tools: Schema.optional(Schema.Array(Schema.Struct({ function: Schema.Struct({ name: Schema.String }) }))),
  options: Schema.optional(Schema.Struct({ num_ctx: Schema.Number })),
  max_tokens: Schema.optional(Schema.Number),
});
type ChatBody = typeof ChatBody.Type;
const chatBodies = (fake: Model) => fake.chats().map((body) => Schema.decodeUnknownSync(ChatBody)(body));
const lastToolResult = (body: ChatBody | undefined) => String(body?.messages.filter((message) => message.role === "tool").at(-1)?.content ?? "");

test("on Ollama, a turn runs runnerbox's own tools through its loop, at the context it set, and only with the tools this turn allows", () =>
  withLocal({ dialect: "ollama", answers: [[{ text: "Looking. " }, { tool: "ci_inbox", arguments: '{"days":14}' }], [{ text: "The VM ran out of memory." }]] }, async (server, fake) => {
    const events = await withClient(server, (client) => Effect.flatMap(saveLocal(client, fake, "ollama"), (account) => oneTurn(client, account.id)));
    assert.deepEqual(ended(events), ["completed", null]);
    assert.deepEqual(
      events.filter((event) => event._tag === "ToolCall" || event._tag === "AgentText").map((event) => (event._tag === "ToolCall" ? event.name : event.text)),
      ["Looking. ", "ci_inbox", "The VM ran out of memory."],
    );
    const [first, second] = chatBodies(fake);
    assert.equal(first?.options?.num_ctx, 32_768, "Ollama is told the context, never left at its own default");
    assert.deepEqual(first?.tools?.map((tool) => tool.function.name).sort(), [...READ_ONLY_TOOL_NAMES, PROPOSE_TOOL_NAME].sort(), "an owner's turn: the read-only tools and propose_change, no shell and no review tools");
    assert.match(lastToolResult(second), /"items"/, "the model got the inbox from the real tool");
    assert.ok(fake.requests.every((request) => request.authorization === undefined && !JSON.stringify(request.body).includes("Bearer")), "the turn's token never reaches the model server");
  }));

test("over the OpenAI dialect, a call split across chunks runs; arguments that aren't JSON and a tool this turn lacks are answered, not run", () =>
  withLocal(
    {
      dialect: "llamacpp",
      models: [{ name: "example-model", tools: true, context: 16_384 }],
      answers: [[{ tool: "ci_inbox", arguments: '{"days": 14' }], [{ tool: "repro_exec", arguments: '{"command":"id"}' }], [{ tool: "ci_inbox", arguments: '{"days": 14}' }], [{ text: "Done." }]],
    },
    async (server, fake) => {
      const events = await withClient(server, (client) => Effect.flatMap(saveLocal(client, fake, "llamacpp"), (account) => oneTurn(client, account.id)));
      assert.deepEqual(ended(events), ["completed", null]);
      const bodies = chatBodies(fake);
      assert.equal(bodies.length, 4);
      assert.equal(bodies[0]?.max_tokens, 4096, "llama.cpp's own context of 16k, below the account's 32k, is the one budgeted for");
      assert.match(lastToolResult(bodies[1]), /^Error: your arguments for ci_inbox weren't a JSON object/);
      assert.match(lastToolResult(bodies[2]), /^Error: repro_exec isn't a tool you have in this turn/);
      assert.match(lastToolResult(bodies[3]), /"items"/, "three chunks of arguments made one call");
    },
  ));

test("a server that stops partway through an answer fails the turn and says so", () =>
  withLocal({ dialect: "ollama", answers: [[{ text: "Half" }, { halt: true }]] }, async (server, fake) => {
    const events = await withClient(server, (client) => Effect.flatMap(saveLocal(client, fake, "ollama"), (account) => oneTurn(client, account.id)));
    const [outcome, message] = ended(events) ?? [];
    assert.equal(outcome, "failed");
    assert.match(String(message), /stopped partway through its answer/);
  }));

test("Stop aborts the request the model server is answering, at once", () =>
  withLocal({ dialect: "llamacpp", answers: [[{ text: "Thinking" }, { hang: true }]] }, async (server, fake) => {
    const started = Date.now();
    const events = await withClient(server, (client) =>
      Effect.flatMap(saveLocal(client, fake, "llamacpp"), (account) =>
        oneTurn(client, account.id, (threadId) =>
          Effect.gen(function* () {
            // Once the model has begun answering.
            while (fake.chats().length === 0) yield* Effect.sleep("10 millis");
            yield* Effect.sleep("50 millis");
            yield* client["threads.interrupt"]({ id: threadId });
          }),
        ),
      ),
    );
    assert.equal(ended(events)?.[0], "interrupted");
    for (let waited = 0; fake.hangsClosed() === 0 && waited < 2000; waited += 20) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(fake.hangsClosed(), 1, "the server saw its connection close");
    assert.ok(Date.now() - started < 5000);
  }));

test("a model server that redirects is refused, in the form, in the account's status and so in a turn", () =>
  withLocal({ dialect: "ollama", redirect: true }, async (server, fake) => {
    const { inspected, status, refused } = await withClient(server, (client) =>
      Effect.gen(function* () {
        const inspected = yield* Effect.flip(client["local.inspect"]({ url: fake.url, lan: false }));
        const account = yield* saveLocal(client, fake, "ollama");
        const refused = yield* Effect.flip(oneTurn(client, account.id));
        return { inspected, status: account.status, refused };
      }),
    );
    assert.equal(inspected._tag === "LocalModelError" && inspected.reason, "address_refused");
    assert.match(String(status.fix), /redirect, which Runnerbox doesn't follow/);
    assert.equal(refused._tag === "ThreadError" && refused.reason, "provider_unavailable");
    assert.ok(fake.requests.every((request) => request.path !== "/api/chat"), "no question was sent");
  }));

test("an address that isn't this machine or the owner's network can't be saved, and one on their network needs their word", async () => {
  const server = await startTestServer();
  try {
    const [publicAddress, lan] = await withClient(server, (client) =>
      Effect.all([
        Effect.flip(client["providers.save"]({ driver: "local", label: "Far", model: null, local: { url: "http://203.0.113.9:11434", kind: "ollama", model: "example-model", contextSize: 32_768, lan: true } })),
        Effect.flip(client["providers.save"]({ driver: "local", label: "Near", model: null, local: { url: "http://192.168.1.20:11434", kind: "ollama", model: "example-model", contextSize: 32_768, lan: false } })),
      ]),
    );
    assert.equal(publicAddress._tag === "LocalModelError" && publicAddress.reason, "address_refused");
    assert.equal(lan._tag === "LocalModelError" && lan.reason, "needs_lan");
  } finally {
    await server.close();
  }
});

test("Settings sees each model with its context and tools, never Ollama's cloud models, and one that can't call tools can't run", () =>
  withLocal(
    {
      dialect: "ollama",
      models: [
        { name: "example-model", tools: true, context: 131_072 },
        { name: "small-model", tools: false, context: 8_192 },
        { name: "example-model:cloud", tools: true, context: 131_072, cloud: true },
        // Named as a cloud model, though the stand-in doesn't mark it so: the name is enough.
        { name: "other-model:CLOUD", tools: true, context: 131_072 },
      ],
    },
    async (server, fake) => {
      const { listed, provider } = await withClient(server, (client) =>
        Effect.gen(function* () {
          const listed = yield* client["local.inspect"]({ url: fake.url, lan: false });
          yield* saveLocal(client, fake, "ollama", "small-model");
          return { listed, provider: (yield* client["providers.list"]()).find((each) => each.driver === "local") };
        }),
      );
      assert.equal(listed.kind, "ollama");
      assert.deepEqual(
        listed.models.map((model) => [model.id, model.contextRuns, model.tools, model.unusable !== null]),
        [
          ["example-model", 32_768, "yes", false],
          ["small-model", 8_192, "no", true],
        ],
      );
      assert.equal(listed.hidden, 2, "cloud models are counted, not offered, whatever their name's case");
      const account = provider?.accounts[0];
      assert.deepEqual([account?.status.available, account?.local?.model], [false, "small-model"]);
      assert.match(String(account?.status.fix), /can't call tools/);
    },
  ));

test("a monitor's look on a local account runs on its own model, never Haiku, and can't propose", () =>
  withLocal({ dialect: "ollama", answers: [[{ text: "Looked." }]] }, async (server, fake) => {
    await withClient(server, (client) =>
      Effect.gen(function* () {
        const account = yield* saveLocal(client, fake, "ollama");
        yield* client["monitors.save"]({ enabled: true, dailyLimit: 5, accountId: account.id, model: null });
      }),
    );
    // As though every item had just appeared.
    const path = join(server.stateDir, ".server", "monitor.json");
    const state = JSON.parse(await readFile(path, "utf8"));
    state.seen = {};
    await writeFile(path, JSON.stringify(state));
    await server.checkMonitors();
    const [body] = chatBodies(fake);
    assert.equal(body?.model, "example-model");
    assert.ok(!body?.tools?.some((tool) => tool.function.name === PROPOSE_TOOL_NAME));
  }));

test("discovery looks only on this machine's loopback, at each server's port, and says what to start where nothing answers", async () => {
  const fake = await startFakeModelServer({ dialect: "lmstudio" });
  const server = await startTestServer({ localPorts: { lmstudio: fake.port, ollama: 9, llamacpp: 9, vllm: 9 } });
  try {
    const found = await withClient(server, (client) => client["local.discover"]());
    assert.deepEqual(found.servers.map((each) => [each.kind, each.url, each.models.map((model) => [model.id, model.contextLoaded])]), [["lmstudio", fake.url, [["example-model", 131_072]]]]);
    assert.deepEqual(found.silent.map((each) => each.label), ["Ollama", "llama.cpp", "vLLM"]);
    assert.match(found.silent[0]!.start, /ollama serve/);
  } finally {
    await server.close();
    await fake.close();
  }
});

test("Test runs one real tool call and times it", () =>
  withLocal({ dialect: "ollama", answers: [[{ tool: "runner_count", arguments: "{}" }], [{ text: "There are 3 runners." }]] }, async (server, fake) => {
    const result = await withClient(server, (client) => client["local.test"]({ url: fake.url, kind: "ollama", model: "example-model", contextSize: 32_768, lan: false }));
    assert.equal(result.calledTool, true);
    assert.equal(result.tokensPerSecond, 30, "Ollama's own timing: 12 tokens in 0.4 s");
    assert.ok(result.firstTokenMs >= 0);
  }));

test("a tool that refuses its arguments answers the model with the error, and the turn goes on", () =>
  withLocal({ dialect: "ollama", answers: [[{ tool: "ci_inbox", arguments: '{"days":500}' }], [{ text: "I asked for too many days." }]] }, async (server, fake) => {
    const events = await withClient(server, (client) => Effect.flatMap(saveLocal(client, fake, "ollama"), (account) => oneTurn(client, account.id)));
    assert.deepEqual(ended(events), ["completed", null]);
    assert.match(lastToolResult(chatBodies(fake)[1]), /^Error: /);
  }));

test("a stored key goes only to the server it was saved for", async () => {
  const first = await startFakeModelServer({ dialect: "ollama" });
  const second = await startFakeModelServer({ dialect: "ollama" });
  const server = await startTestServer();
  try {
    await withClient(server, (client) =>
      Effect.gen(function* () {
        const account = yield* client["providers.save"]({ driver: "local", label: "Workstation", model: null, apiKey: KEY, local: { url: first.url, kind: "ollama", model: "example-model", contextSize: 32_768, lan: false } });
        yield* client["local.inspect"]({ url: second.url, lan: false, accountId: account.id });
        yield* client["local.test"]({ url: second.url, kind: "ollama", model: "example-model", contextSize: 32_768, lan: false, accountId: account.id }).pipe(Effect.ignore);
        // Moved to another address with no key typed: the key is dropped, not carried along.
        const moved = yield* client["providers.save"]({ id: account.id, driver: "local", label: "Workstation", model: null, local: { url: second.url, kind: "ollama", model: "example-model", contextSize: 32_768, lan: false } });
        assert.equal(moved.keyLast4, null);
      }),
    );
    assert.ok(first.requests.some((request) => request.authorization === `Bearer ${KEY}`), "the server it was saved for gets it");
    assert.ok(second.requests.length > 0 && second.requests.every((request) => request.authorization === undefined), "another address never does");
  } finally {
    await server.close();
    await first.close();
    await second.close();
  }
});

test("an Ollama saved as another kind is refused, so its cloud models can't pass as local", () =>
  withLocal({ dialect: "ollama" }, async (server, fake) => {
    const account = await withClient(server, (client) => client["providers.save"]({ driver: "local", label: "Workstation", model: null, local: { url: fake.url, kind: "openai", model: "example-model", contextSize: 32_768, lan: false } }));
    assert.equal(account.status.available, false);
    assert.match(String(account.status.fix), /answers as Ollama/);
  }));

test("a context too small for a thread can't be saved, and says what it needs", async () => {
  const server = await startTestServer();
  try {
    const refused = await withClient(server, (client) => Effect.flip(client["providers.save"]({ driver: "local", label: "Tiny", model: null, local: { url: "http://127.0.0.1:9", kind: "ollama", model: "example-model", contextSize: 4096, lan: false } })));
    assert.equal(refused._tag === "LocalModelError" && refused.reason, "context_too_small");
    assert.match(refused.message, /at least 16,384/);
  } finally {
    await server.close();
  }
});

test("a removed local default stays the default, gone, so a monitor's look and a new turn are refused, never moved to Claude", () =>
  withLocal({ dialect: "ollama" }, async (server, fake) => {
    const { refused, providers } = await withClient(server, (client) =>
      Effect.gen(function* () {
        const account = yield* saveLocal(client, fake, "ollama");
        yield* client["accounts.setDefault"]({ id: account.id });
        yield* client["accounts.remove"]({ id: account.id });
        const [item] = (yield* client["inbox.list"]({ days: 14 })).items;
        const thread = yield* client["threads.create"]({ subject: { _tag: "inbox", itemId: item!.id }, days: 14 });
        return { refused: yield* Effect.flip(client["threads.startTurn"]({ id: thread.id, text: "Why?" })), providers: yield* client["providers.list"]() };
      }),
    );
    assert.equal(refused._tag === "ThreadError" && refused.reason, "account_not_found");
    assert.ok(providers.every((provider) => provider.accounts.every((account) => !account.isDefault)));
  }));

test("a local default that's gone is never replaced by Claude: a turn that needs the default is refused", async () => {
  const server = await startTestServer({ provider: makeFakeProvider({ turns: [[{ text: "Claude answered." }]] }) });
  try {
    const path = join(server.stateDir, ".server", "accounts.json");
    await writeFile(path, JSON.stringify({ v: 1, defaultId: "local-0a1b2c3d", builtInModel: null, accounts: [] }));
    const { refused, providers } = await withClient(server, (client) =>
      Effect.gen(function* () {
        const [item] = (yield* client["inbox.list"]({ days: 14 })).items;
        const thread = yield* client["threads.create"]({ subject: { _tag: "inbox", itemId: item!.id }, days: 14 });
        return { refused: yield* Effect.flip(client["threads.startTurn"]({ id: thread.id, text: "Why?" })), providers: yield* client["providers.list"]() };
      }),
    );
    assert.equal(refused._tag === "ThreadError" && refused.reason, "account_not_found");
    assert.ok(providers.every((provider) => provider.accounts.every((account) => !account.isDefault)), "nothing stands in as the default");
  } finally {
    await server.close();
  }
});

test("a server that drops the connection as a turn starts says it may have restarted, not that it isn't running", () =>
  withLocal({ dialect: "ollama", dropOn: "/api/show" }, async (server, fake) => {
    const account = await withClient(server, (client) => saveLocal(client, fake, "ollama"));
    assert.equal(account.status.available, false);
    assert.match(String(account.status.fix), /closed the connection before it answered\. If it just restarted, ask again\./);
  }));
