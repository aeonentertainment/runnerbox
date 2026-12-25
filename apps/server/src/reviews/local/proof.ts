import type { ReviewCoverage } from "@runnerbox/contracts";
import * as Schema from "effect/Schema";
import type { CodeReader } from "./code.ts";
import { pathIn } from "./code.ts";
import { answer, gather, type Model } from "./converse.ts";
import {
  DESCRIPTION_CHARS,
  JUDGE_AFTER_LINES,
  JUDGE_BEFORE_LINES,
  JUDGE_FILES,
  JUDGE_MAX_LINES,
  JUDGE_SYSTEM,
  judgeAsk,
  LENSES,
  MAX_FINDINGS,
  MAX_SUSPECTS_PER_ASK,
  MAX_TRACE_STEPS,
  MAX_TRACED,
  MAX_UNITS,
  SAME_SUSPECT_LINES,
  SUSPECT_ASK,
  SUSPECT_STEPS,
  SUSPECTS_SHARE,
  suspectSystem,
  TRACE_ASK,
  TRACE_CONTEXT_LINES,
  TRACE_SHARE,
  TRACE_STEPS,
  TRACE_SYSTEM,
  UNIT_DIFF_CHARS,
} from "./prompts.ts";
import type { Unit } from "./units.ts";

// A local model's review, in three steps, each in short conversations of its own (prompts.ts has
// every prompt and limit):
//   1. Suspects: each part of the change, its code numbered and given up front, is asked each lens.
//   2. Trace: each suspect, in a fresh conversation that tries to disprove it, answered with the
//      lines it runs, quoted. A quote counts only when the server finds it in the file near its
//      line, and a trace only when its quotes hold and one is in a changed file. No model checks that.
//   3. Judgement: every traced suspect at once, with the code they touch in view.
// The model's own confidence and severity are never asked for: only the judgement decides.

const Suspect = Schema.Struct({ title: Schema.String, path: Schema.String, startLine: Schema.Int, endLine: Schema.Int, body: Schema.String });
const Suspects = Schema.Struct({ findings: Schema.Array(Suspect) });
const Step = Schema.Struct({ path: Schema.String, line: Schema.Int, quote: Schema.String, says: Schema.String });
const Trace = Schema.Struct({ trigger: Schema.String, steps: Schema.Array(Step), whatGuardsIt: Schema.String, wrongResult: Schema.String, real: Schema.Boolean });
const Verdicts = Schema.Struct({ verdicts: Schema.Array(Schema.Struct({ suspect: Schema.Int, follow: Schema.String, real: Schema.Boolean })) });
type Suspect = typeof Suspect.Type;

type SkipWhy = ReviewCoverage["skipped"][number]["why"];
export type Proven = { readonly title: string; readonly path: string; readonly startLine: number; readonly endLine: number; readonly body: string };

export type ProofInput = {
  readonly model: Model;
  readonly code: CodeReader;
  readonly changed: ReadonlyArray<string>;
  readonly units: ReadonlyArray<Unit>;
  readonly title: string;
  readonly description: string;
  // The share of the review's time used so far, 0 to 1. Each step starts only while there's time
  // for what follows it.
  readonly elapsed: () => number;
  // Whether the review's time ran out, which aborts the request in flight: what's proven by then is kept.
  readonly timedOut: () => boolean;
  readonly progress: (read: number, of: number) => void;
};

export async function prove(input: ProofInput): Promise<{ readonly findings: ReadonlyArray<Proven>; readonly coverage: ReviewCoverage }> {
  const skipped: Array<ReviewCoverage["skipped"][number]> = [];
  const skip = (unit: Unit, why: SkipWhy) => skipped.push({ path: unit.path, from: unit.from, to: unit.to, why });
  const state = { read: 0, looked: 0 };
  const coverage = (): ReviewCoverage => ({ parts: input.units.length, read: state.read, skipped });
  try {
    return { findings: await steps(input, skip, state), coverage: coverage() };
  } catch (error) {
    if (!input.timedOut()) throw error;
    // The part in flight and every one after it weren't read.
    for (const unit of input.units.slice(state.looked)) skip(unit, "out_of_time");
    return { findings: [], coverage: coverage() };
  }
}

async function steps(input: ProofInput, skip: (unit: Unit, why: SkipWhy) => void, state: { read: number; looked: number }): Promise<ReadonlyArray<Proven>> {
  const { model, code, changed, units, elapsed } = input;
  const about = `Pull request: ${input.title}\n${input.description.slice(0, DESCRIPTION_CHARS)}`;

  const suspects: Array<Suspect> = [];
  for (const [index, unit] of units.entries()) {
    if (unit.tooBig) skip(unit, "too_big");
    else if (index >= MAX_UNITS) skip(unit, "too_many");
    else if (elapsed() >= SUSPECTS_SHARE) skip(unit, "out_of_time");
    else {
      const numbered = await code.numbered(unit.path, unit.from, unit.to, model.signal);
      const shown = `${about}\n\n${unit.path}, lines ${unit.from} to ${unit.to} after the change:\n${numbered}\n\nWhat changed in this file:\n${unit.diff.slice(0, UNIT_DIFF_CHARS)}`;
      let answered = false;
      for (const lens of LENSES) {
        const messages = await gather(model, code, suspectSystem(lens), shown, SUSPECT_STEPS);
        const found = await answer(model, messages, SUSPECT_ASK, Suspects, false);
        if (found === null) continue;
        answered = true;
        suspects.push(...found.findings.slice(0, MAX_SUSPECTS_PER_ASK).map((each) => ({ ...each, path: pathIn(changed, each.path) })));
      }
      if (answered) state.read += 1;
      else skip(unit, "no_answer");
    }
    state.looked = index + 1;
    input.progress(state.read, units.length);
  }

  const traced: Array<{ readonly suspect: Suspect; readonly trigger: string; readonly wrongResult: string }> = [];
  const seen: Array<Suspect> = [];
  for (const suspect of suspects.slice(0, MAX_TRACED)) {
    if (elapsed() >= TRACE_SHARE) break;
    if (seen.some((each) => each.path === suspect.path && Math.abs(each.startLine - suspect.startLine) < SAME_SUSPECT_LINES)) continue;
    seen.push(suspect);
    const near = await code.numbered(suspect.path, suspect.startLine - TRACE_CONTEXT_LINES, suspect.endLine + TRACE_CONTEXT_LINES, model.signal);
    const messages = await gather(model, code, TRACE_SYSTEM, `Suspected bug in ${suspect.path}:${suspect.startLine}-${suspect.endLine}\n${suspect.title}\n${suspect.body}\n\n${suspect.path}:\n${near}`, TRACE_STEPS);
    const trace = await answer(model, messages, TRACE_ASK, Trace, true);
    if (trace === null || !trace.real) continue;
    const steps = trace.steps.slice(0, MAX_TRACE_STEPS).map((step) => ({ ...step, path: pathIn(changed, step.path) }));
    const held = [];
    for (const step of steps) if (await code.quoted(step.path, step.line, step.quote, model.signal)) held.push(step);
    if (held.length < Math.min(2, steps.length) || !held.some((step) => changed.includes(step.path))) continue;
    traced.push({ suspect, trigger: trace.trigger, wrongResult: trace.wrongResult });
  }

  if (traced.length === 0) return [];
  const paths = [...new Set(traced.map((each) => each.suspect.path))].slice(0, JUDGE_FILES);
  const windows = [];
  for (const path of paths) {
    const lines = traced.filter((each) => each.suspect.path === path).map((each) => each.suspect.startLine);
    const from = Math.max(1, Math.min(...lines) - JUDGE_BEFORE_LINES);
    const to = Math.min(from + JUDGE_MAX_LINES, Math.max(...lines) + JUDGE_AFTER_LINES);
    windows.push(`${path}, lines ${from} to ${to}:\n${await code.numbered(path, from, to, model.signal)}`);
  }
  const listed = traced.map((each, index) => `[${index}] ${each.suspect.path}:${each.suspect.startLine} ${each.suspect.title}\nTrigger: ${each.trigger.slice(0, 500)}\nResult: ${each.wrongResult.slice(0, 300)}`).join("\n\n");
  const judged = await answer(model, [{ role: "system", content: JUDGE_SYSTEM }], `${about}\n\n${windows.join("\n\n")}\n\n${judgeAsk(listed)}`, Verdicts, true);
  const kept = new Set((judged?.verdicts ?? []).filter((each) => each.real).map((each) => each.suspect));
  return traced
    .filter((_, index) => kept.has(index))
    .slice(0, MAX_FINDINGS)
    .map(({ suspect, trigger, wrongResult }) => ({ title: suspect.title, path: suspect.path, startLine: suspect.startLine, endLine: suspect.endLine, body: `${trigger} ${wrongResult}` }));
}
