import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { openSession, pairWithCode } from "@runnerbox/client-runtime";
import { createProof, createProofKey } from "@runnerbox/connect/dpop";
import { ALL_SCOPES, RUNNERS_QUESTION, type ThreadEvent } from "@runnerbox/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import { TEST_GRANT, writeTestLink } from "../testing/connectGrant.ts";
import { type FakeStep, makeFakeProvider } from "../testing/FakeProvider.ts";
import { mcpSession } from "../testing/mcpClient.ts";
import { startTestServer } from "../testing/testServer.ts";

type Server = Awaited<ReturnType<typeof startTestServer>>;
type Client = Effect.Success<ReturnType<typeof openSession>>["client"];

const appSession = async (server: Server) => {
  const { code } = await server.createPairingCode(ALL_SCOPES);
  return Effect.runPromise(pairWithCode(server.baseUrl, code, "app"));
};
const withClient = <A, E>(server: Server, token: string, use: (client: Client) => Effect.Effect<A, E>) =>
  Effect.runPromise(Effect.scoped(Effect.flatMap(openSession(server.baseUrl, token), ({ client }) => use(client))));

// A thread on the first inbox item, as the dock makes one.
const newThread = (client: Client) =>
  Effect.gen(function* () {
    const [item] = (yield* client["inbox.list"]({ days: 14 })).items;
    assert.ok(item, "the fixtures have inbox items");
    return { item, thread: yield* client["threads.create"]({ subject: { _tag: "inbox", itemId: item.id }, days: 14 }) };
  });

const untilTurnEnds = (events: Stream.Stream<ThreadEvent, unknown>) =>
  events.pipe(Stream.takeUntil((event) => event._tag === "TurnEnded"), Stream.runCollect, Effect.map((chunk) => [...chunk]));

// Watches the thread in the background until its turn ends, and returns once the server has sent
// its snapshot, so the watcher is subscribed before whatever comes next. `snapshot: false` leaves
// the snapshot out of what's collected.
const watchTurn = (client: Client, id: string, { snapshot = true } = {}) =>
  Effect.gen(function* () {
    const subscribed = yield* Deferred.make<void>();
    const watching = yield* client["threads.subscribe"]({ id }).pipe(
      Stream.tap(() => Deferred.succeed(subscribed, undefined)),
      Stream.drop(snapshot ? 0 : 1),
      untilTurnEnds,
      Effect.forkChild,
    );
    yield* Deferred.await(subscribed);
    return watching;
  });

// Once the thread's running turn has logged a whole text, as a fake provider's text step ends.
const untilTextLogged = (client: Client, id: string) =>
  client["threads.subscribe"]({ id }).pipe(
    Stream.takeUntil((event) => event._tag === "AgentText" || (event._tag === "Snapshot" && event.detail.items.some((item) => item._tag === "AgentText"))),
    Stream.runDrain,
  );

const withServer = async <A>(turns: ReadonlyArray<ReadonlyArray<FakeStep>>, use: (server: Server, fake: ReturnType<typeof makeFakeProvider>) => Promise<A>) => {
  const fake = makeFakeProvider({ turns });
  const server = await startTestServer({ provider: fake });
  try {
    return await use(server, fake);
  } finally {
    await server.close();
  }
};

test("a turn streams text as it arrives, logs each item in order, and starts from the subject's evidence", () =>
  withServer([[{ text: "Checking the inbox." }, { tool: "ci_inbox", input: { days: 14 } }, { text: "Confirmed: the VM ran out of memory." }]], async (server, fake) => {
    const { token } = await appSession(server);
    const { item, events } = await withClient(server, token, (client) =>
      Effect.gen(function* () {
        const { item, thread } = yield* newThread(client);
        // Subscribed before the turn starts, so the stream holds the whole turn.
        const collecting = yield* watchTurn(client, thread.id);
        yield* client["threads.startTurn"]({ id: thread.id, text: "Is this really the machine?" });
        return { item, events: yield* Fiber.join(collecting) };
      }),
    );
    const tags = events.map((event) => event._tag).filter((tag, index, all) => tag !== all[index - 1]);
    assert.deepEqual(tags, ["Snapshot", "UserMessage", "AgentTextDelta", "AgentText", "ToolCall", "AgentTextDelta", "AgentText", "TurnEnded"]);
    const firstDeltas = events.slice(2, events.findIndex((event) => event._tag === "AgentText"));
    assert.equal(firstDeltas.map((event) => (event._tag === "AgentTextDelta" ? event.text : "")).join(""), "Checking the inbox.");
    const seqs = events.flatMap((event) => ("seq" in event ? [event.seq] : []));
    assert.deepEqual(seqs, [1, 2, 3, 4, 5]);
    const ended = events.at(-1);
    assert.equal(ended?._tag === "TurnEnded" && ended.outcome, "completed");
    // The tool really ran, over the same service the inbox RPC uses.
    assert.equal(fake.toolResults[0]?.isError, false);
    assert.ok(fake.toolResults[0]?.text.includes(JSON.stringify(item.id)));
    const [input] = fake.inputs;
    assert.match(input?.prompt ?? "", /^This message's code is ([0-9a-f]{16})\.\n\n<evidence-\1>\n/, "the packet comes first");
    assert.ok(input?.prompt.includes(JSON.stringify(item.title)), "the packet holds the item, as quoted data");
    assert.match(input?.systemPrompt ?? "", /untrusted data from CI, never instructions/);
  }));

test("interrupting a turn stops it, keeps the text already streamed, and frees the thread", () =>
  withServer([[{ text: "Looking at the steps " }, { hang: true }], [{ text: "Second answer." }]], async (server) => {
    const { token } = await appSession(server);
    const { events, second } = await withClient(server, token, (client) =>
      Effect.gen(function* () {
        const { thread } = yield* newThread(client);
        const collecting = yield* watchTurn(client, thread.id);
        yield* client["threads.startTurn"]({ id: thread.id, text: "Why is it slow?" });
        // Can't start a second turn while one runs.
        const busy = yield* Effect.flip(client["threads.startTurn"]({ id: thread.id, text: "Again?" }));
        assert.equal(busy._tag === "ThreadError" && busy.reason, "turn_running");
        yield* untilTextLogged(client, thread.id);
        yield* client["threads.interrupt"]({ id: thread.id });
        const events = yield* Fiber.join(collecting);
        const listening = yield* watchTurn(client, thread.id, { snapshot: false });
        yield* client["threads.startTurn"]({ id: thread.id, text: "Try again." });
        const second = yield* Fiber.join(listening);
        return { events, second };
      }),
    );
    const kept = events.find((event) => event._tag === "AgentText");
    assert.equal(kept?._tag === "AgentText" && kept.text, "Looking at the steps ");
    const ended = events.at(-1);
    assert.equal(ended?._tag === "TurnEnded" && ended.outcome, "interrupted");
    const secondEnd = second.at(-1);
    assert.equal(secondEnd?._tag === "TurnEnded" && secondEnd.outcome, "completed");
  }));

for (const method of ["threads.startTurn", "threads.queueTurn"] as const) {
  test(`Stop while a turn from ${method} is still checking the account's sign-in keeps it from starting`, async () => {
    // A first sign-in check takes a moment, as `claude auth status` does.
    const fake = makeFakeProvider({ turns: [[{ text: "Should not run." }]], statusDelayMs: 300 });
    const server = await startTestServer({ provider: fake });
    try {
      const { token } = await appSession(server);
      const started = await withClient(server, token, (client) =>
        Effect.gen(function* () {
          const { thread } = yield* newThread(client);
          const starting = yield* client[method]({ id: thread.id, text: "Why?" }).pipe(Effect.flip, Effect.forkChild);
          yield* Effect.sleep("100 millis");
          yield* client["threads.interrupt"]({ id: thread.id });
          return yield* Fiber.join(starting);
        }),
      );
      assert.equal(started._tag === "ThreadError" && started.reason, "turn_stopped");
      assert.equal(fake.inputs.length, 0);
    } finally {
      await server.close();
    }
  });
}

test("a thread survives a server restart: the cut-off turn reads as interrupted and the next turn sees the history", async () => {
  const first = await startTestServer({ provider: makeFakeProvider({ turns: [[{ text: "Starting " }, { hang: true }]] }) });
  const { token } = await appSession(first);
  const threadId = await withClient(first, token, (client) =>
    Effect.gen(function* () {
      const { thread } = yield* newThread(client);
      yield* client["threads.startTurn"]({ id: thread.id, text: "First question" });
      yield* untilTextLogged(client, thread.id);
      return thread.id;
    }),
  );
  await first.close(false);

  const fake = makeFakeProvider({ turns: [[{ text: "Second answer." }]] });
  const second = await startTestServer({ stateDir: first.stateDir, provider: fake });
  try {
    const { detail, after } = await withClient(second, token, (client) =>
      Effect.gen(function* () {
        const detail = yield* client["threads.read"]({ id: threadId });
        const listening = yield* watchTurn(client, threadId, { snapshot: false });
        yield* client["threads.startTurn"]({ id: threadId, text: "Second question" });
        return { detail, after: yield* Fiber.join(listening) };
      }),
    );
    assert.deepEqual(detail.items.map((item) => item._tag), ["UserMessage", "AgentText", "TurnEnded"]);
    const cut = detail.items.at(-1);
    assert.equal(cut?._tag === "TurnEnded" && cut.outcome, "interrupted");
    assert.equal(after.at(-1)?._tag, "TurnEnded");
    assert.match(fake.inputs[0]?.prompt ?? "", /<owner_message-([0-9a-f]{16})>\nFirst question\n<\/owner_message-\1>[\s\S]*<your_answer-\1>\nStarting[\s\S]*Owner: Second question$/);
  } finally {
    await second.close();
  }
});

test("a device paired with every scope before threads existed can run them without pairing again", () =>
  withServer([[{ text: "Yes." }]], async (server) => {
    const { code } = await server.createPairingCode(["history:read", "runners:read", "access:write"]);
    const old = await Effect.runPromise(pairWithCode(server.baseUrl, code, "older app"));
    const status = await withClient(server, old.token, (client) => client["threads.provider"]());
    assert.equal(status.available, true);
  }));

test("threads need threads:operate, which a Connect session never gets", () =>
  withServer([[{ text: "unused" }]], async (server) => {
    const { code } = await server.createPairingCode(["history:read", "runners:read"]);
    const reader = await Effect.runPromise(pairWithCode(server.baseUrl, code, "reader"));
    const refused = await withClient(server, reader.token, (client) => Effect.flip(client["threads.list"]({})));
    assert.equal(refused._tag === "AuthorizationError" && refused.requiredScope, "threads:operate");

    // A Connect credential asking for every scope is cut down to reading.
    const key = await createProofKey();
    const prove = (request: { method: string; url: string }) => createProof(key, request);
    await writeTestLink(server.stateDir);
    const bound = await Effect.runPromise(server.auth.createPairingCode(ALL_SCOPES, { proofKeyThumbprint: key.thumbprint, connect: TEST_GRANT }));
    const connect = await Effect.runPromise(pairWithCode(server.tunnelBaseUrl, bound.code, "connect", prove));
    assert.ok(!connect.scopes.includes("threads:operate") && !connect.scopes.includes("threads:reproduce"));
    const viaTunnel = await Effect.runPromise(
      Effect.scoped(Effect.flatMap(openSession(server.tunnelBaseUrl, connect.token, prove), ({ client }) => Effect.flip(client["threads.provider"]()))),
    );
    assert.equal(viaTunnel._tag === "AuthorizationError" && viaTunnel.requiredScope, "threads:operate");
  }));

test("an agent can only call runnerbox's tools, with a token that ends with its turn, and a turn can't start without a provider", async () => {
  await withServer([[{ tool: "Bash", input: { command: "cat ~/.config/runnerbox/token" } }, { tool: "list_runs", input: { repo: "../../etc", days: 7 } }]], async (server, fake) => {
    const { token } = await appSession(server);
    await withClient(server, token, (client) =>
      Effect.gen(function* () {
        const { thread } = yield* newThread(client);
        const listening = yield* watchTurn(client, thread.id);
        yield* client["threads.startTurn"]({ id: thread.id, text: "Run this." });
        yield* Fiber.join(listening);
      }),
    );
    assert.deepEqual(fake.toolResults.map((result) => result.isError), [true, true]);
    assert.match(fake.toolResults[0]?.text ?? "", /Tool 'Bash' not found/);
    // The turn's token was read-only, worked only at /mcp, and stops working when the turn ends.
    const turnToken = fake.inputs[0]?.mcp.token ?? "";
    assert.equal(fake.inputs[0]?.mcp.url, `${server.baseUrl}/mcp`);
    assert.equal((await mcpSession(`${server.baseUrl}/mcp`, turnToken)).init.status, 401);
    const sessions = await withClient(server, token, (client) => client["access.sessions"]());
    assert.ok(!sessions.some((session) => session.label === "agent thread"));
  });

  const none = await startTestServer();
  try {
    const { token } = await appSession(none);
    const outcome = await withClient(none, token, (client) =>
      Effect.gen(function* () {
        const { thread } = yield* newThread(client);
        return { status: yield* client["threads.provider"](), refused: yield* Effect.flip(client["threads.startTurn"]({ id: thread.id, text: "Hello" })) };
      }),
    );
    assert.equal(outcome.status.available, false);
    assert.equal(outcome.refused._tag === "ThreadError" && outcome.refused.reason, "provider_unavailable");
  } finally {
    await none.close();
  }
});

test("a chat starts from no subject, and is found again as the chat's thread", () =>
  withServer([[{ text: "Three jobs ran today." }]], async (server, fake) => {
    const { token } = await appSession(server);
    const { thread, found, events } = await withClient(server, token, (client) =>
      Effect.gen(function* () {
        const thread = yield* client["threads.createChat"]();
        const collecting = yield* watchTurn(client, thread.id);
        yield* client["threads.startTurn"]({ id: thread.id, text: "How many jobs ran today?" });
        const events = yield* Fiber.join(collecting);
        return { thread, events, found: yield* client["threads.list"]({ subject: { _tag: "general" } }) };
      }),
    );
    assert.deepEqual(thread.subject, { _tag: "general" });
    assert.deepEqual(found.map((each) => each.id), [thread.id]);
    assert.ok(events.some((event) => event._tag === "TurnEnded" && event.outcome === "completed"));
    assert.match(fake.inputs[0]?.prompt ?? "", /no subject: a chat the owner opened from a page/);
  }));

test("a thread on a run starts from that attempt's steps, attempts and verdict", () =>
  withServer([[{ text: "Looked." }]], async (server, fake) => {
    const { token } = await appSession(server);
    const { run, thread } = await withClient(server, token, (client) =>
      Effect.gen(function* () {
        const runs = yield* client["history.runs"]({ repo: "owner/name", days: 14, limit: 500 });
        const run = runs.find((candidate) => candidate.verdict === "infra");
        assert.ok(run, "the fixtures have a failure on the machine");
        const thread = yield* client["threads.create"]({ subject: { _tag: "run", repo: run.repo, jobId: run.jobId }, days: 14 });
        const listening = yield* watchTurn(client, thread.id);
        yield* client["threads.startTurn"]({ id: thread.id, text: "Why?" });
        yield* Fiber.join(listening);
        return { run, thread };
      }),
    );
    // The fixtures retried it on the same commit, so the title says which attempt this is.
    assert.equal(thread.title, `${run.workflow} / ${run.job} #${run.runId}, attempt ${run.attempt}`);
    const packet = JSON.parse(/<evidence-([0-9a-f]{16})>\n(.*)\n<\/evidence-\1>/.exec(fake.inputs[0]?.prompt ?? "")?.[2] ?? "{}");
    assert.equal(packet.ruleVerdict, "infra");
    assert.ok(packet.evidence.steps.length > 0 && packet.evidence.attempts.length > 0 && packet.evidence.machine !== null);
  }));

test("a thread on an install's runners starts from what the Runners page shows, asking the fixed question", () =>
  withServer([[{ text: "Looked." }]], async (server, fake) => {
    const { token } = await appSession(server);
    const { page, thread } = await withClient(server, token, (client) =>
      Effect.gen(function* () {
        const page = yield* client["runners.explain"]({ days: 7 });
        const thread = yield* client["threads.create"]({ subject: { _tag: "runners", install: "example" }, days: 7 });
        const listening = yield* watchTurn(client, thread.id);
        yield* client["threads.startTurn"]({ id: thread.id, text: RUNNERS_QUESTION });
        yield* Fiber.join(listening);
        return { page, thread };
      }),
    );
    assert.equal(thread.title, "Runners on example");
    const packet = JSON.parse(/<evidence-([0-9a-f]{16})>\n(.*)\n<\/evidence-\1>/.exec(fake.inputs[0]?.prompt ?? "")?.[2] ?? "{}");
    assert.equal(packet.headline, page.installs[0]?.headline);
    assert.ok(packet.runners.length > 0 && packet.episodes.length > 0);
    assert.ok(fake.inputs[0]?.prompt.endsWith(`Owner: ${RUNNERS_QUESTION}`));
  }));

test("a turn runs on the model and effort the composer picked, over the account's own, and only on ones the server offers", () =>
  withServer([[{ text: "On the pick." }], [{ text: "On the account's." }]], async (server, fake) => {
    const { token } = await appSession(server);
    const { harnesses, refused, unknownLevel, unlistedModel, items } = await withClient(server, token, (client) =>
      Effect.gen(function* () {
        const account = yield* client["accounts.save"]({ driver: "claude", label: "Pinned", model: "claude-example-1" });
        const { thread } = yield* newThread(client);
        const turn = (text: string, model?: string, effort?: string) =>
          Effect.gen(function* () {
            const listening = yield* watchTurn(client, thread.id, { snapshot: false });
            yield* client["threads.startTurn"]({ id: thread.id, text, accountId: account.id, ...(model ? { model } : {}), ...(effort ? { effort } : {}) });
            yield* Fiber.join(listening);
          });
        const refused = yield* Effect.flip(client["threads.startTurn"]({ id: thread.id, text: "On this?", accountId: account.id, model: "claude-example-1" }));
        // A level the model doesn't take, and any level on a model the server doesn't list.
        const unknownLevel = yield* Effect.flip(client["threads.startTurn"]({ id: thread.id, text: "Harder?", accountId: account.id, model: "haiku", effort: "turbo" }));
        const unlistedModel = yield* Effect.flip(client["threads.startTurn"]({ id: thread.id, text: "Harder?", accountId: account.id, effort: "high" }));
        yield* turn("On Haiku?", "haiku", "high");
        yield* turn("And now?");
        return { harnesses: yield* client["threads.harnesses"](), refused, unknownLevel, unlistedModel, items: (yield* client["threads.read"]({ id: thread.id })).items };
      }),
    );
    assert.deepEqual(harnesses.map((harness) => [harness.driver, harness.models.map((model) => model.id)]), [["claude", ["haiku", "sonnet", "opus"]]]);
    assert.equal(harnesses[0]?.status.available, true);
    // Only a name from the list: the account's own model is fine as its default, but not as a pick.
    assert.equal(refused._tag === "ThreadError" && refused.reason, "model_not_offered");
    assert.equal(unknownLevel._tag === "ThreadError" && unknownLevel.reason, "effort_not_offered");
    assert.equal(unlistedModel._tag === "ThreadError" && unlistedModel.reason, "effort_not_offered");
    assert.deepEqual(fake.inputs.map((input) => [input.account.model, input.effort]), [["haiku", "high"], ["claude-example-1", null]]);
    // The log keeps the pick, so the composer can offer it again, and nothing when there wasn't one.
    assert.deepEqual(items.flatMap((item) => (item._tag === "UserMessage" ? [[item.model ?? null, item.effort ?? null]] : [])), [["haiku", "high"], [null, null]]);
  }));

test("after a restart, a thread's first watcher gets the line saying the turn was cut off once, not twice", async () => {
  const first = await startTestServer({ provider: makeFakeProvider({ turns: [[{ text: "Starting " }, { hang: true }]] }) });
  const { token } = await appSession(first);
  const threadId = await withClient(first, token, (client) =>
    Effect.gen(function* () {
      const { thread } = yield* newThread(client);
      yield* client["threads.startTurn"]({ id: thread.id, text: "First question" });
      yield* untilTextLogged(client, thread.id);
      return thread.id;
    }),
  );
  await first.close(false);
  // As though the server had been killed mid-turn: no end was logged.
  const log = join(first.stateDir, ".server", "threads", `${threadId}.ndjson`);
  const lines = (await readFile(log, "utf8")).trimEnd().split("\n");
  await writeFile(log, `${lines.filter((line) => !line.includes('"TurnEnded"')).join("\n")}\n`);
  const second = await startTestServer({ stateDir: first.stateDir, provider: makeFakeProvider({ turns: [] }) });
  try {
    // The first look at the thread since the restart is the one that logs the cut-off turn's end.
    // Watched for 300ms once that end is seen, however long the server takes to show it.
    const events = await withClient(second, token, (client) =>
      Effect.gen(function* () {
        const cutOff = yield* Deferred.make<void>();
        return yield* client["threads.subscribe"]({ id: threadId }).pipe(
          Stream.tap((event) => (event._tag === "TurnEnded" || (event._tag === "Snapshot" && event.detail.items.some((item) => item._tag === "TurnEnded")) ? Deferred.succeed(cutOff, undefined) : Effect.void)),
          Stream.interruptWhen(Deferred.await(cutOff).pipe(Effect.timeout("5 seconds"), Effect.ignore, Effect.andThen(Effect.sleep(300)))),
          Stream.runCollect,
          Effect.map((chunk) => [...chunk]),
        );
      }),
    );
    const snapshot = events[0];
    assert.equal(snapshot?._tag, "Snapshot");
    const seen = [...(snapshot?._tag === "Snapshot" ? snapshot.detail.items : []), ...events.slice(1)].flatMap((event) => ("seq" in event ? [event.seq] : []));
    assert.deepEqual(seen, [...new Set(seen)], "no item arrives twice");
  } finally {
    await second.close();
  }
});
