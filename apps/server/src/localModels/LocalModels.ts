import { LocalModelError, type LocalAccountServer, type LocalDiscovery, type LocalServer, LocalServerKind, type LocalTestResult } from "@runnerbox/contracts";
import { totalmem } from "node:os";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { AccountStore } from "../accounts/AccountStore.ts";
import * as StateLogs from "../history/StateLogs.ts";
import * as RunnerState from "../runners/RunnerState.ts";
import type { ChatChunk, Chat } from "../threads/provider/local/chat.ts";
import { type Lookup, originOf, resolveTarget, systemLookup } from "../threads/provider/local/address.ts";
import { KINDS } from "../threads/provider/local/kinds.ts";
import { runLoop } from "../threads/provider/local/loop.ts";
import { prepare } from "../threads/provider/local/prepare.ts";
import { chatFor, detectKind, listModels } from "../threads/provider/local/servers.ts";

// What Settings, Providers asks before it saves a local model's account: which servers answer on
// this machine's own loopback, which models one address has, and how one model does on a real
// tool call. Each request goes through the same address policy a turn's does.

export type Inspect = { readonly url: string; readonly lan: boolean; readonly apiKey?: string; readonly accountId?: string };
export type Test = Inspect & { readonly kind: LocalServerKind; readonly model: string; readonly contextSize: number };

export class LocalModels extends Context.Service<
  LocalModels,
  {
    readonly discover: Effect.Effect<LocalDiscovery>;
    readonly inspect: (input: Inspect) => Effect.Effect<LocalServer, LocalModelError>;
    readonly test: (input: Test) => Effect.Effect<LocalTestResult, LocalModelError>;
  }
>()("runnerbox/server/localModels/LocalModels") {}

const DISCOVER_MS = 4_000;
// The samples that say how big each install's VM is now.
const CI_WINDOW_MS = 6 * 3_600_000;
const INSPECT_MS = 60_000;
// Loading a model from disk is most of a first test.
const TEST_MS = 180_000;

const asError = (error: unknown, url: string, ms: number) =>
  error instanceof LocalModelError
    ? error
    : error instanceof Error && error.name === "TimeoutError"
      ? new LocalModelError({ reason: "timeout", detail: `${url} didn't finish answering in ${ms / 1000} s.` })
      : new LocalModelError({ reason: "bad_response", detail: `Couldn't ask ${url}: ${error instanceof Error ? error.message : "it failed"}.` });

// The kind whose usual port this is, on this machine, to say what to start.
const kindAt = (url: string) => {
  const parsed = URL.canParse(url) ? new URL(url) : null;
  if (parsed === null || !["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname)) return null;
  return LocalServerKind.literals.find((kind) => String(KINDS[kind].port) === parsed.port) ?? null;
};

// `ports` moves where discovery looks for a kind, for tests and the fixture server.
export type Ports = Partial<Record<LocalServerKind, number>>;

export const makeWith = (lookup: Lookup, ports: Ports = {}) =>
  Effect.gen(function* () {
    const accounts = yield* AccountStore;
    const logs = yield* StateLogs.StateLogs;
    const runners = yield* RunnerState.RunnerState;
    // What CI holds on this machine, from what `up` records: each install's VM at its latest size,
    // and the memory it keeps free on the host. Job VMs' own sizes aren't recorded, so they aren't
    // counted. Unreadable records count as none.
    const ciReserve = Effect.gen(function* () {
      const samples = yield* logs.samples(Date.now() - CI_WINDOW_MS);
      const latestVm = new Map(samples.flatMap(({ install, sample }) => (sample.vm ? [[install, sample.vm.totalMiB] as const] : [])));
      const floors = (yield* runners.current).map((install) => install.memoryFloor?.hostMiB ?? 0);
      return ([...latestVm.values()].reduce((sum, mib) => sum + mib, 0) + floors.reduce((sum, mib) => sum + mib, 0)) * 2 ** 20;
    }).pipe(Effect.orElseSucceed(() => 0));
    // The key typed, else the stored key of the account being changed, only for the server it was
    // saved for: asking another address with it would hand it to whoever answers there.
    const keyFor = (input: Inspect) =>
      input.apiKey !== undefined
        ? Effect.succeed<string | null>(input.apiKey)
        : input.accountId === undefined
          ? Effect.succeed(null)
          : accounts.resolve(input.accountId).pipe(
              Effect.map((account) => (account.local !== undefined && originOf(account.local.url) === originOf(input.url) ? account.apiKey : null)),
              Effect.orElseSucceed(() => null),
            );

    // `ci` is what CI holds of this machine's memory, said beside it for a server on loopback.
    const look = async (url: string, lan: boolean, apiKey: string | null, ci: number, signal: AbortSignal): Promise<LocalServer> => {
      const target = await resolveTarget(url, lan, lookup);
      if (target instanceof LocalModelError) throw target;
      const endpoint = { target, apiKey };
      const known = kindAt(url);
      const kind = await detectKind(endpoint, signal).catch((error: unknown) => {
        if (error instanceof LocalModelError && error.reason === "unreachable" && known !== null) throw new LocalModelError({ reason: "unreachable", detail: `Nothing answers at ${target.url}. ${KINDS[known].start}` });
        throw error;
      });
      if (kind === null) throw new LocalModelError({ reason: "not_a_model_server", detail: `Something answers at ${target.url}, but not as Ollama, LM Studio, llama.cpp or vLLM do.` });
      const { models, hidden } = await listModels(endpoint, kind, signal);
      // Whether a model fits only means something for this machine's own memory.
      return { url: target.url, kind, label: KINDS[kind].label, models, hidden, ...(target.addressClass === "loopback" ? { machineMemoryBytes: totalmem(), ciMemoryBytes: ci } : {}) };
    };

    const inspect = (input: Inspect) =>
      Effect.gen(function* () {
        const apiKey = yield* keyFor(input);
        const ci = yield* ciReserve;
        return yield* Effect.tryPromise({
          try: (signal) => look(input.url, input.lan, apiKey, ci, AbortSignal.any([signal, AbortSignal.timeout(INSPECT_MS)])),
          catch: (error) => asError(error, input.url, INSPECT_MS),
        });
      });

    // Each known port on loopback, at once. A port where nothing answers says what to start.
    const discover = Effect.flatMap(ciReserve, (ci) => Effect.promise(async (signal): Promise<LocalDiscovery> => {
      const kinds = LocalServerKind.literals.flatMap((kind) => {
        const port = ports[kind] ?? KINDS[kind].port;
        return port === null ? [] : [{ kind, url: `http://127.0.0.1:${port}` }];
      });
      const found = await Promise.all(kinds.map(({ url }) => look(url, false, null, ci, AbortSignal.any([signal, AbortSignal.timeout(DISCOVER_MS)])).catch(() => null)));
      return {
        servers: found.filter((server) => server !== null),
        silent: kinds.filter((_, index) => found[index] === null).map(({ kind, url }) => ({ label: KINDS[kind].label, url, start: KINDS[kind].start, ...(KINDS[kind].command === null ? {} : { command: KINDS[kind].command }) })),
      };
    }));

    // One question that needs one tool: the time to the model's first word, and its speed on the answer.
    const trial = async (server: LocalAccountServer, apiKey: string | null, signal: AbortSignal): Promise<LocalTestResult> => {
      const { endpoint, contextSize, facts } = await prepare(server, apiKey, signal, lookup);
      const started = performance.now();
      let firstTokenMs: number | null = null;
      let speed: number | null = null;
      let calledTool = false;
      const chat = chatFor(endpoint, server.kind, facts.thinks);
      const timed: Chat = async function* (request, inner) {
        let first: number | null = null;
        for await (const chunk of chat(request, inner)) {
          if (chunk._tag !== "End") {
            first ??= performance.now();
            firstTokenMs ??= first - started;
          } else speed = speedOf(chunk, first);
          yield chunk;
        }
      };
      const tools = {
        list: async () => [{ name: "runner_count", description: "How many runners this machine has.", parameters: { type: "object", properties: {}, additionalProperties: false } }],
        call: async () => {
          calledTool = true;
          return { text: '{"runners": 3}', isError: false };
        },
      };
      await runLoop(
        { model: server.model, contextSize, systemPrompt: "You are checking that you can call tools. Call runner_count once, then answer in one short sentence.", prompt: "How many runners does this machine have?", images: [], allowedTools: ["runner_count"], maxSteps: 1 },
        timed,
        tools,
        () => {},
        signal,
      );
      return { firstTokenMs: Math.round(firstTokenMs ?? performance.now() - started), tokensPerSecond: speed, calledTool };
    };

    const test = (input: Test) =>
      keyFor(input).pipe(
        Effect.flatMap((apiKey) =>
          Effect.tryPromise({
            try: (signal) => trial({ url: input.url, kind: input.kind, model: input.model, contextSize: input.contextSize, lan: input.lan }, apiKey, AbortSignal.any([signal, AbortSignal.timeout(TEST_MS)])),
            catch: (error) => asError(error, input.url, TEST_MS),
          }),
        ),
      );

    return LocalModels.of({ discover, inspect, test });
  });

// Tokens a second on one answer: the server's own timing when it gives one (Ollama), else from its
// first token to its end.
function speedOf(end: Extract<ChatChunk, { _tag: "End" }>, first: number | null) {
  if (end.outputTokens === null || end.outputTokens === 0) return null;
  const ms = end.outputMs ?? (first === null ? null : performance.now() - first);
  return ms === null || ms <= 0 ? null : Math.round((end.outputTokens / ms) * 1000 * 10) / 10;
}

export const layerWith = (ports: Ports = {}) => Layer.effect(LocalModels, makeWith(systemLookup, ports));
export const layer = layerWith();
