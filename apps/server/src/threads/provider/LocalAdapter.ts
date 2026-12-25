import { createHash } from "node:crypto";
import { LocalModelError, type ProviderStatus } from "@runnerbox/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { HARNESSES } from "./harnesses.ts";
import type { Lookup } from "./local/address.ts";
import { systemLookup } from "./local/address.ts";
import { runLoop } from "./local/loop.ts";
import { mcpTools } from "./local/mcpTools.ts";
import { prepare } from "./local/prepare.ts";
import { chatFor } from "./local/servers.ts";
import { LocalProviderAdapter, ProviderError, type ProviderEvent, type StatusAccount, type TurnInput } from "./ProviderAdapter.ts";
import { turnMaxSteps, turnToolNames } from "./runnerboxTools.ts";

const PROVIDER = HARNESSES.local.label;
// How long one turn may take in all, inside the 30 minutes its tool token lasts.
const TURN_MS = 25 * 60_000;
const STATUS_MS = 5_000;
// A server that answers is asked again every 30 s; one that didn't, after 5 s, so starting it shows soon.
const STATUS_TTL_MS = { ready: 30_000, not: 5_000 };

const messageOf = (error: unknown) => (error instanceof LocalModelError ? error.detail : error instanceof Error ? `The local model's turn failed: ${error.message}` : "The local model's turn failed.");

// A local account can run turns when its server answers at an allowed address with the model, able
// to call tools, asked again after a while for each server, model and key.
export const makeWith = (lookup: Lookup) =>
  Effect.sync(() => {
    const checked = new Map<string, { readonly at: number; ttl: number; readonly status: Promise<ProviderStatus> }>();
    const check = (account: NonNullable<StatusAccount["local"]>) =>
      prepare(account.server, account.apiKey, AbortSignal.timeout(STATUS_MS), lookup).then(
        (): ProviderStatus => ({ provider: PROVIDER, available: true, fix: null }),
        (error: unknown): ProviderStatus => ({
          provider: PROVIDER,
          available: false,
          fix: error instanceof Error && error.name === "TimeoutError" ? `${account.server.url} didn't answer in ${STATUS_MS / 1000} s.` : messageOf(error),
        }),
      );
    const status = (account: StatusAccount) =>
      Effect.promise(() => {
        if (account.local === undefined) return Promise.resolve<ProviderStatus>({ provider: PROVIDER, available: false, fix: "This account has no model server." });
        const key = createHash("sha256").update(JSON.stringify([account.local.server, account.local.apiKey])).digest("hex");
        const now = Date.now();
        const cached = checked.get(key);
        if (cached !== undefined && now - cached.at < cached.ttl) return cached.status;
        const fresh = { at: now, ttl: STATUS_TTL_MS.ready, status: check(account.local) };
        void fresh.status.then((status) => {
          if (!status.available) fresh.ttl = STATUS_TTL_MS.not;
        });
        checked.set(key, fresh);
        return fresh.status;
      });

    // The loop runs beside the stream and feeds it. Ending the stream, by Stop, an error or the
    // server stopping, aborts whatever request is in flight at once.
    const runTurn = (input: TurnInput) =>
      Stream.callback<ProviderEvent, ProviderError>((queue) =>
        Effect.gen(function* () {
          const controller = yield* Effect.acquireRelease(
            Effect.sync(() => new AbortController()),
            (each) => Effect.sync(() => each.abort(new Error("The turn was stopped."))),
          );
          const deadline = yield* Effect.acquireRelease(
            Effect.sync(() => setTimeout(() => controller.abort(new LocalModelError({ reason: "timeout", detail: `The turn passed ${TURN_MS / 60_000} minutes, so Runnerbox stopped it.` })), TURN_MS)),
            (timer) => Effect.sync(() => clearTimeout(timer)),
          );
          const server = input.account.local;
          const turn = async () => {
            if (server === undefined) throw new LocalModelError({ reason: "model_missing", detail: "This account has no model server." });
            const { endpoint, contextSize, facts } = await prepare(server, input.account.apiKey, controller.signal, lookup);
            // A model its server says can't see images gets none, and is told so.
            const blind = facts.vision === "no" && input.images.length > 0;
            const prompt = blind ? `${input.prompt}\n\n[Runnerbox didn't send the ${input.images.length} attached image(s): ${server.model} can't read images.]` : input.prompt;
            await runLoop(
              { model: server.model, contextSize, systemPrompt: input.systemPrompt, prompt, images: blind ? [] : input.images, allowedTools: turnToolNames(input), maxSteps: turnMaxSteps(input) },
              chatFor(endpoint, server.kind, facts.thinks),
              mcpTools(input.mcp, controller.signal),
              (event) => Queue.offerUnsafe(queue, event),
              controller.signal,
            );
          };
          yield* Effect.sync(() => {
            turn().then(
              () => {
                Queue.offerUnsafe(queue, { _tag: "Done", costUsd: 0 });
                Queue.endUnsafe(queue);
              },
              (error: unknown) => {
                clearTimeout(deadline);
                // A stop ends the stream itself; a deadline says why.
                const reason: unknown = controller.signal.aborted ? controller.signal.reason : error;
                if (controller.signal.aborted && !(reason instanceof LocalModelError)) return;
                Queue.failCauseUnsafe(queue, Cause.fail(new ProviderError({ message: messageOf(reason) })));
              },
            );
          });
        }),
      );

    return LocalProviderAdapter.of({ status, models: Effect.succeed([]), runTurn });
  });

export const layer = Layer.effect(LocalProviderAdapter, makeWith(systemLookup));
