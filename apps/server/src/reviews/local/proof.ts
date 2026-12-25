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
  MIN_HELD_STEPS,
  QUOTE_NEAR_LINES,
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
import type { Unit, Unread } from "./units.ts";

// A local model's review, in three steps, each in short conversations of its own (prompts.ts has
// every prompt and limit):
//   1. Suspects: each part of the change, its code numbered and given up front, is asked each lens.
//   2. Trace: each suspect, in a fresh conversation that tries to disprove it, answered with the
//      lines it runs, quoted, and what might prevent it. The server checks each quote is in the file
//      near its line, and keeps a trace only when its quotes hold, one at or near the suspect's own
//      lines in a changed file. No model checks that, and the trace doesn't decide.
//   3. Judgement: the traced suspects together, with the code they touch in view, which alone says
//      which are real.
// Every suspect ends settled, as a finding, a repeat or ruled out, or unsettled, and every part
// read or skipped with why, so coverage tells a review that read everything from one that didn't.
// The model's own confidence and severity are never asked for.

const Suspect = Schema.Struct({ title: Schema.String, path: Schema.String, startLine: Schema.Int, endLine: Schema.Int, body: Schema.String });
const Suspects = Schema.Struct({ findings: Schema.Array(Suspect) });
const Step = Schema.Struct({ path: Schema.String, line: Schema.Int, quote: Schema.String, says: Schema.String });
const Trace = Schema.Struct({ trigger: Schema.String, steps: Schema.Array(Step), whatGuardsIt: Schema.String, wrongResult: Schema.String });
const Verdicts = Schema.Struct({ verdicts: Schema.Array(Schema.Struct({ suspect: Schema.Int, follow: Schema.String, real: Schema.Boolean })) });
type Suspect = typeof Suspect.Type;
type Traced = { readonly suspect: Suspect; readonly trigger: string; readonly guards: string; readonly wrongResult: string };

type SkipWhy = ReviewCoverage["skipped"][number]["why"];
export type Proven = { readonly title: string; readonly path: string; readonly startLine: number; readonly endLine: number; readonly body: string };

export type ProofInput = {
  // `model` asks for suspects and traces, and its signal aborts once the review's time is up;
  // `judge`'s a while after, so what's traced by then is still judged.
  readonly model: Model;
  readonly judge: Model;
  readonly code: CodeReader;
  readonly units: ReadonlyArray<Unit>;
  readonly unread: ReadonlyArray<Unread>;
  readonly title: string;
  readonly description: string;
  // The share of the review's time used so far, 0 to 1. Each step starts only while there's time
  // for what follows it.
  readonly elapsed: () => number;
  // Whether each signal was aborted for time rather than by a stop, which ends the review instead.
  readonly outOfTime: { readonly model: () => boolean; readonly judge: () => boolean };
  readonly progress: (read: number, of: number) => void;
};

// Runs `step`, or, once `timedOut` says time aborted it, says so with false. A stop is rethrown.
async function inTime(timedOut: () => boolean, step: () => Promise<void>) {
  try {
    await step();
    return true;
  } catch (error) {
    if (timedOut()) return false;
    throw error;
  }
}

export async function prove(input: ProofInput): Promise<{ readonly findings: ReadonlyArray<Proven>; readonly coverage: ReviewCoverage }> {
  const { model, judge, code, units, elapsed } = input;
  const changed = [...new Set(units.map((unit) => unit.path))];
  const about = `Pull request: ${input.title}\n${input.description.slice(0, DESCRIPTION_CHARS)}`;
  const skipped: Array<ReviewCoverage["skipped"][number]> = [];
  const skip = (unit: Unit, why: SkipWhy) => skipped.push({ path: unit.path, from: unit.from, to: unit.to, why });
  let read = 0;
  let looked = 0;
  let unsettled = 0;

  const suspects: Array<Suspect> = [];
  const readAll = await inTime(input.outOfTime.model, async () => {
    for (const [index, unit] of units.entries()) {
      if (unit.tooBig) skip(unit, "too_big");
      else if (index >= MAX_UNITS) skip(unit, "too_many");
      else if (elapsed() >= SUSPECTS_SHARE) skip(unit, "out_of_time");
      else {
        const numbered = await code.numbered(unit.path, unit.from, unit.to, model.signal);
        if (numbered === null) skip(unit, "unreadable");
        else {
          const shown = `${about}\n\n${unit.path}, lines ${unit.from} to ${unit.to} after the change:\n${numbered}\n\nWhat changed there:\n${unit.diff.slice(0, UNIT_DIFF_CHARS)}`;
          let missing: SkipWhy | null = null;
          for (const lens of LENSES) {
            const messages = await gather(model, code, suspectSystem(lens), shown, SUSPECT_STEPS);
            const found = await answer(model, messages, SUSPECT_ASK, Suspects, false);
            if (found._tag !== "Given") missing ??= found._tag === "Full" ? "context_full" : "no_answer";
            else suspects.push(...found.value.findings.slice(0, MAX_SUSPECTS_PER_ASK).map((each) => ({ ...each, path: pathIn(changed, each.path) })));
          }
          if (missing === null) read += 1;
          else skip(unit, missing);
        }
      }
      looked = index + 1;
      input.progress(read, units.length);
    }
  });
  // The part in flight when time ran out, and every one after it, weren't read.
  if (!readAll) for (const unit of units.slice(looked)) skip(unit, "out_of_time");

  // A suspect near one already raised in the same file is the same one, and settled with it.
  const distinct: Array<Suspect> = [];
  for (const suspect of suspects) if (!distinct.some((each) => each.path === suspect.path && Math.abs(each.startLine - suspect.startLine) < SAME_SUSPECT_LINES)) distinct.push(suspect);
  const toTrace = distinct.slice(0, MAX_TRACED);
  unsettled += distinct.length - toTrace.length;

  const traced: Array<Traced> = [];
  let next = 0;
  await inTime(input.outOfTime.model, async () => {
    for (; next < toTrace.length && elapsed() < TRACE_SHARE; next += 1) {
      const suspect = toTrace[next]!;
      const near = await code.numbered(suspect.path, suspect.startLine - TRACE_CONTEXT_LINES, suspect.endLine + TRACE_CONTEXT_LINES, model.signal);
      // A suspect in a file that isn't in the change, or a place that isn't in the file, is ruled out.
      if (!changed.includes(suspect.path) || near === null || near === "") continue;
      const messages = await gather(model, code, TRACE_SYSTEM, `Suspected bug in ${suspect.path}:${suspect.startLine}-${suspect.endLine}\n${suspect.title}\n${suspect.body}\n\n${suspect.path}:\n${near}`, TRACE_STEPS);
      const trace = await answer(model, messages, TRACE_ASK, Trace, true);
      if (trace._tag !== "Given") {
        unsettled += 1;
        continue;
      }
      if (await holds(code, changed, suspect, trace.value.steps, model.signal)) traced.push({ suspect, trigger: trace.value.trigger, guards: trace.value.whatGuardsIt, wrongResult: trace.value.wrongResult });
    }
  });
  // Those not traced, the one in flight when time ran out included, are unsettled.
  unsettled += toTrace.length - next;

  const findings: Array<Proven> = [];
  const files = [...new Set(traced.map((each) => each.suspect.path))];
  for (let at = 0; at < files.length; at += JUDGE_FILES) {
    const batch = traced.filter((each) => files.slice(at, at + JUDGE_FILES).includes(each.suspect.path));
    const finished = await inTime(input.outOfTime.judge, async () => {
      findings.push(...(await judgeBatch(judge, code, about, batch, () => (unsettled += 1))));
    });
    // This batch and every one after it went unjudged.
    if (!finished) {
      unsettled += traced.filter((each) => files.slice(at).includes(each.suspect.path)).length;
      break;
    }
  }
  unsettled += Math.max(0, findings.length - MAX_FINDINGS);
  return { findings: findings.slice(0, MAX_FINDINGS), coverage: { parts: units.length, read, skipped, files: [...input.unread], suspects: distinct.length, unsettled } };
}

// Whether a trace holds: enough of its steps quote, on lines of their own, what the file has near
// that line, and one of them is at or near the suspect's own lines.
async function holds(code: CodeReader, changed: ReadonlyArray<string>, suspect: Suspect, steps: ReadonlyArray<typeof Step.Type>, signal: AbortSignal) {
  const lines = new Map<string, typeof Step.Type>();
  for (const step of steps.slice(0, MAX_TRACE_STEPS)) {
    const path = pathIn(changed, step.path);
    const key = `${path}:${step.line}`;
    if (!lines.has(key)) lines.set(key, { ...step, path });
  }
  const held: Array<typeof Step.Type> = [];
  for (const step of lines.values()) if (await code.quoted(step.path, step.line, step.quote, signal)) held.push(step);
  const own = held.some((step) => step.path === suspect.path && step.line >= suspect.startLine - QUOTE_NEAR_LINES && step.line <= Math.max(suspect.startLine, suspect.endLine) + QUOTE_NEAR_LINES);
  return own && held.length >= Math.min(MIN_HELD_STEPS, lines.size);
}

// One judgement of `batch`, with the code of its files in view. A suspect it leaves out, or names
// twice or by a number it wasn't given, is unsettled, as is the whole batch when it gives no answer.
async function judgeBatch(judge: Model, code: CodeReader, about: string, batch: ReadonlyArray<Traced>, unsettle: () => void): Promise<ReadonlyArray<Proven>> {
  const windows: Array<string> = [];
  for (const path of [...new Set(batch.map((each) => each.suspect.path))]) {
    const lines = batch.filter((each) => each.suspect.path === path).map((each) => each.suspect.startLine);
    const from = Math.max(1, Math.min(...lines) - JUDGE_BEFORE_LINES);
    const to = Math.min(from + JUDGE_MAX_LINES, Math.max(...lines) + JUDGE_AFTER_LINES);
    windows.push(`${path}, lines ${from} to ${to}:\n${(await code.numbered(path, from, to, judge.signal)) ?? ""}`);
  }
  const listed = batch
    .map((each, index) => `[${index}] ${each.suspect.path}:${each.suspect.startLine} ${each.suspect.title}\nTrigger: ${each.trigger.slice(0, 500)}\nWhat might prevent it: ${each.guards.slice(0, 400)}\nResult: ${each.wrongResult.slice(0, 300)}`)
    .join("\n\n");
  const judged = await answer(judge, [{ role: "system", content: JUDGE_SYSTEM }], `${about}\n\n${windows.join("\n\n")}\n\n${judgeAsk(listed)}`, Verdicts, true);
  if (judged._tag !== "Given") {
    for (const _ of batch) unsettle();
    return [];
  }
  const verdicts = new Map<number, boolean>();
  const named = new Map<number, number>();
  for (const each of judged.value.verdicts) named.set(each.suspect, (named.get(each.suspect) ?? 0) + 1);
  for (const each of judged.value.verdicts) if (each.suspect >= 0 && each.suspect < batch.length && named.get(each.suspect) === 1) verdicts.set(each.suspect, each.real);
  const kept: Array<Proven> = [];
  for (const [index, each] of batch.entries()) {
    const real = verdicts.get(index);
    if (real === undefined) unsettle();
    else if (real) kept.push({ title: each.suspect.title, path: each.suspect.path, startLine: each.suspect.startLine, endLine: each.suspect.endLine, body: `${each.trigger} ${each.wrongResult}` });
  }
  return kept;
}
