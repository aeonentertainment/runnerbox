import { LocalModelError } from "@runnerbox/contracts";
import * as Effect from "effect/Effect";
import { prepare } from "../threads/provider/local/prepare.ts";
import { chatFor } from "../threads/provider/local/servers.ts";
import { ProviderError } from "../threads/provider/ProviderAdapter.ts";
import { codeOf } from "./local/code.ts";
import { prove } from "./local/proof.ts";
import { unitsOf } from "./local/units.ts";
import type { ReviewStrategy } from "./ReviewStrategy.ts";

// A review on a model on the owner's own hardware, by proof.ts's steps, reading the head commit in
// process. It costs nothing, so its cost is 0. Its findings are only those the judgement kept after
// a trace the server checked, so each counts as one to fix; it gives no score, verdict or summary,
// which a small model's numbers didn't earn. It stops politely when its time is up, keeping what's
// proven, and its coverage says what it read.

const MAX_TITLE = 80;
const MAX_BODY = 1_200;

const failedOn = (error: unknown) =>
  new ProviderError({ message: error instanceof LocalModelError ? error.detail : error instanceof Error ? `The local model's review failed: ${error.message}` : "The local model's review failed." });

export const localStrategy: ReviewStrategy<ProviderError> = (material, hooks) =>
  Effect.tryPromise({
    try: async (signal) => {
      const server = material.account.local;
      if (server === undefined) throw new LocalModelError({ reason: "model_missing", detail: "This account has no model server." });
      const started = Date.now();
      const timer = new AbortController();
      const stop = () => timer.abort(signal.reason);
      signal.addEventListener("abort", stop, { once: true });
      const deadline = setTimeout(() => timer.abort(new Error("The review's time is up.")), material.limitMs);
      try {
        const { endpoint, contextSize, facts } = await prepare(server, material.account.apiKey, timer.signal);
        await Effect.runPromise(hooks.asked);
        const units = unitsOf(material.diff);
        const changed = [...new Set(units.map((unit) => unit.path))];
        const code = codeOf({ ...material.code, changed });
        const { findings, coverage } = await prove({
          model: { chat: chatFor(endpoint, server.kind, facts.thinks), model: server.model, contextSize, signal: timer.signal },
          code,
          changed,
          units,
          title: material.pull.title,
          description: material.pull.description,
          elapsed: () => (Date.now() - started) / material.limitMs,
          timedOut: () => timer.signal.aborted && !signal.aborted,
          progress: (read, of) => void Effect.runFork(hooks.progress(read, of)),
        });
        return {
          findings: findings.map((each) => ({ priority: "P1" as const, title: each.title.slice(0, MAX_TITLE), path: each.path, startLine: each.startLine, endLine: Math.max(each.startLine, each.endLine), body: each.body.slice(0, MAX_BODY), rule: null })),
          costUsd: 0,
          filesRead: new Set(units.filter((unit) => !coverage.skipped.some((skip) => skip.path === unit.path && skip.from === unit.from)).map((unit) => unit.path)).size,
          coverage,
        };
      } finally {
        clearTimeout(deadline);
        signal.removeEventListener("abort", stop);
      }
    },
    catch: failedOn,
  });
