import { LocalModelError } from "@runnerbox/contracts";
import * as Effect from "effect/Effect";
import { GENERATION } from "../threads/provider/local/http.ts";
import { prepare } from "../threads/provider/local/prepare.ts";
import { chatFor } from "../threads/provider/local/servers.ts";
import { ProviderError } from "../threads/provider/ProviderAdapter.ts";
import { codeOf } from "./local/code.ts";
import { prove } from "./local/proof.ts";
import { JUDGE_GRACE_MS } from "./local/prompts.ts";
import { unitsOf } from "./local/units.ts";
import type { ReviewStrategy } from "./ReviewStrategy.ts";

// A review on a model on the owner's own hardware, by proof.ts's steps, reading the head commit in
// process. It costs nothing, so its cost is 0. Its findings are only those the judgement kept after
// a trace the server checked, so each counts as one to fix; it gives no score, verdict or summary,
// and never an all-clear. Once its time is up it stops asking for suspects and traces, and judges
// what's traced for a short while more. Its requests are bounded by that, not a turn's own limit.

const MAX_TITLE = 80;
const MAX_BODY = 1_200;
const TIME_UP = "The review's time is up.";

const failedOn = (error: unknown) =>
  new ProviderError({ message: error instanceof LocalModelError ? error.detail : error instanceof Error ? `The local model's review failed: ${error.message}` : "The local model's review failed." });

// A title on one line, with no characters that turn text around where it's shown.
const oneLine = (text: string) => text.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "").replace(/\s+/g, " ").trim();

// A controller that aborts with `signal`, and on its own once `ms` have passed.
function timed(signal: AbortSignal, ms: number) {
  const controller = new AbortController();
  const stop = () => controller.abort(signal.reason);
  signal.addEventListener("abort", stop, { once: true });
  const timer = setTimeout(() => controller.abort(new Error(TIME_UP)), ms);
  return { signal: controller.signal, end: () => (clearTimeout(timer), signal.removeEventListener("abort", stop)) };
}

export const localStrategy: ReviewStrategy<ProviderError> = (material, hooks) =>
  Effect.tryPromise({
    try: async (signal) => {
      const server = material.account.local;
      if (server === undefined) throw new LocalModelError({ reason: "model_missing", detail: "This account has no model server." });
      const started = Date.now();
      const asking = timed(signal, material.limitMs);
      const judging = timed(signal, material.limitMs + JUDGE_GRACE_MS);
      try {
        const { endpoint, contextSize, facts } = await prepare(server, material.account.apiKey, asking.signal);
        await Effect.runPromise(hooks.asked);
        const units = unitsOf(material.diff);
        const code = codeOf({ ...material.code, changed: [...new Set(units.map((unit) => unit.path))] });
        const chat = chatFor(endpoint, server.kind, facts.thinks, { ...GENERATION, totalMs: material.limitMs + JUDGE_GRACE_MS });
        const { findings, coverage } = await prove({
          model: { chat, model: server.model, contextSize, signal: asking.signal },
          judge: { chat, model: server.model, contextSize, signal: judging.signal },
          code,
          units,
          title: material.pull.title,
          description: material.pull.description,
          elapsed: () => (Date.now() - started) / material.limitMs,
          stopped: () => signal.aborted,
          progress: (read, of) => void Effect.runFork(hooks.progress(read, of)),
        });
        return {
          findings: findings.map((each) => ({ priority: "P1" as const, title: oneLine(each.title).slice(0, MAX_TITLE) || "A suspected bug", path: each.path, startLine: each.startLine, endLine: each.endLine, body: each.body.slice(0, MAX_BODY), rule: null })),
          costUsd: 0,
          filesRead: new Set(units.map((unit) => unit.path)).size,
          coverage,
        };
      } finally {
        asking.end();
        judging.end();
      }
    },
    catch: failedOn,
  });
