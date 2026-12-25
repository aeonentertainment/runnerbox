import { type ReviewCoverage, UNREAD_NAMED } from "@runnerbox/contracts";
import * as Schema from "effect/Schema";
import type { ChatMessage } from "../../threads/provider/local/chat.ts";
import type { CodeReader } from "./code.ts";
import { pathIn, squash, withoutNumbers } from "./code.ts";
import { answer, gather, type Model } from "./converse.ts";
import {
  DESCRIPTION_CHARS,
  JUDGE_AFTER_LINES,
  JUDGE_BEFORE_LINES,
  JUDGE_MAX_LINES,
  JUDGE_SUSPECTS,
  JUDGE_SYSTEM,
  JUDGE_TOKENS,
  judgeAsk,
  LENSES,
  MAX_FINDING_LINES,
  MAX_FINDINGS,
  MAX_SUSPECTS_PER_ASK,
  MAX_TRACE_STEPS,
  MAX_TRACED,
  MAX_UNITS,
  MIN_QUOTE_CHARS,
  MIN_QUOTES,
  QUOTE_NEAR_LINES,
  SUSPECT_ASK,
  SUSPECT_STEPS,
  SUSPECTS_SHARE,
  suspectSystem,
  TRACE_AGAIN,
  TRACE_ASK,
  TRACE_CONTEXT_LINES,
  TRACE_SHARE,
  TRACE_STEPS,
  TRACE_SYSTEM,
  TRACE_TOKENS,
  UNIT_DIFF_CHARS,
} from "./prompts.ts";
import type { Unit } from "./units.ts";

// A local model's review, in three steps, each in short conversations of its own (prompts.ts has
// every prompt and limit):
//   1. Suspects: each part of the change, its code numbered and given up front, is asked each lens.
//   2. Trace: each suspect, in a fresh conversation, answered with the lines it runs, quoted, and
//      what might prevent it. The server checks each quote is in the file near its line, and keeps
//      a trace only when two different quotes hold, one at or near the suspect's own lines in a
//      changed file; one that doesn't is traced once more. No model checks that, and the trace
//      doesn't decide.
//   3. Judgement: the traced suspects, a few at a time with the code they touch in view, which
//      alone says which are real.
// Two findings in one file whose traces quote the same line at their own lines are one cause, kept
// once, naming the other's line.
// It counts the parts it read and the suspects it couldn't prove or rule out, and keeps every
// finding it proved however it ends. It never says the change is clean: a local model misses bugs.

const Suspect = Schema.Struct({ title: Schema.String, path: Schema.String, startLine: Schema.Int, endLine: Schema.Int, body: Schema.String });
const Suspects = Schema.Struct({ findings: Schema.Array(Suspect) });
const Step = Schema.Struct({ path: Schema.String, line: Schema.Int, quote: Schema.String, says: Schema.String });
const Trace = Schema.Struct({ trigger: Schema.String, steps: Schema.Array(Step), whatGuardsIt: Schema.String, wrongResult: Schema.String });
const Verdicts = Schema.Struct({ verdicts: Schema.Array(Schema.Struct({ suspect: Schema.Int, follow: Schema.String, real: Schema.Boolean })) });
type Suspect = typeof Suspect.Type;
// `guessed` when the model named no changed file, so the part it was reading stands in for it.
type Raised = Suspect & { readonly guessed: boolean };
type Held = { readonly path: string; readonly line: number };
// `own`: the quotes that held at or near the suspect's own lines.
type Traced = { readonly suspect: Suspect; readonly trigger: string; readonly guards: string; readonly wrongResult: string; readonly own: ReadonlyArray<Held> };

export type Proven = { readonly title: string; readonly path: string; readonly startLine: number; readonly endLine: number; readonly body: string };

export type ProofInput = {
  // `model` asks for suspects and traces, and its signal aborts once the review's time is up;
  // `judge`'s a while after, so what's traced by then is still judged.
  readonly model: Model;
  readonly judge: Model;
  readonly code: CodeReader;
  readonly units: ReadonlyArray<Unit>;
  readonly title: string;
  readonly description: string;
  // The share of the review's time used so far, 0 to 1. Each step starts only while there's time
  // for what follows it.
  readonly elapsed: () => number;
  // Whether the review was stopped, which ends it, rather than its time running out.
  readonly stopped: () => boolean;
  readonly progress: (read: number, of: number) => void;
};

// Runs `step`, and gives what it failed with for any reason but a stop, which is rethrown, or null.
async function unlessStopped(stopped: () => boolean, step: () => Promise<void>): Promise<{ readonly error: unknown } | null> {
  try {
    await step();
    return null;
  } catch (error) {
    if (stopped()) throw error;
    return { error };
  }
}

// Whether two traced suspects are one cause: in the same file, their traces quoting the same line at
// their own lines. A line quoted elsewhere, as a function's first, or the same text on another line,
// isn't enough.
const sameCause = (a: Traced, b: Traced) => a.suspect.path === b.suspect.path && a.own.some((one) => b.own.some((other) => one.path === other.path && one.line === other.line));

// The files with a part it didn't read, each whole when it read none of it, the first few by path.
function unreadOf(units: ReadonlyArray<Unit>, read: ReadonlySet<Unit>) {
  const left = new Map<string, boolean>();
  for (const unit of units) if (!read.has(unit)) left.set(unit.path, true);
  if (left.size === 0) return {};
  for (const unit of read) if (left.has(unit.path)) left.set(unit.path, false);
  return { unread: { files: left.size, named: [...left].slice(0, UNREAD_NAMED).map(([path, whole]) => ({ path, whole })) } };
}

export async function prove(input: ProofInput): Promise<{ readonly findings: ReadonlyArray<Proven>; readonly coverage: ReviewCoverage }> {
  const { model, judge, code, units, elapsed } = input;
  const changed = [...new Set(units.map((unit) => unit.path))];
  const about = `Pull request: ${input.title}\n${input.description.slice(0, DESCRIPTION_CHARS)}`;
  const read = new Set<Unit>();
  let unsettled = 0;

  // Once its time is up, or its server fails it, a part in flight and those after it aren't read.
  const suspects: Array<Raised> = [];
  const failed = await unlessStopped(input.stopped, async () => {
    for (const [index, unit] of units.entries()) {
      if (unit.tooBig || index >= MAX_UNITS || elapsed() >= SUSPECTS_SHARE) continue;
      const numbered = await code.numbered(unit.path, unit.from, unit.to, model.signal);
      if (numbered === null) continue;
      const shown = `${about}\n\n${unit.path}, lines ${unit.from} to ${unit.to} after the change:\n${numbered}\n\nWhat changed there:\n${unit.diff.slice(0, UNIT_DIFF_CHARS)}`;
      let answered = true;
      for (const lens of LENSES) {
        const messages = await gather(model, code, suspectSystem(lens), shown, SUSPECT_STEPS);
        const found = await answer(model, messages, SUSPECT_ASK, Suspects, false);
        if (found._tag !== "Given") answered = false;
        else
          suspects.push(
            ...found.value.findings.slice(0, MAX_SUSPECTS_PER_ASK).map((each) => {
              const path = pathIn(changed, each.path, unit.path);
              return changed.includes(path) ? { ...each, path, guessed: false } : { ...each, path: unit.path, guessed: true };
            }),
          );
      }
      if (answered) read.add(unit);
      input.progress(read.size, units.length);
    }
  });
  // A model server that failed before answering for any part read nothing, which isn't finding
  // nothing: the review fails with its reason. Only time running out leaves a review with nothing read.
  if (failed !== null && read.size === 0 && !model.signal.aborted) throw failed.error;

  // Each suspect in turn, traced and judged on its own: one that repeats another is found only once
  // both are proven (`sameCause`), so a neighbour ruled out never hides a real one. Past MAX_TRACED,
  // or once time is up, the rest are unsettled, as is one whose trace twice gave no answer or quotes that don't hold, unless
  // its file was only guessed, which its quotes then didn't bear out, so it's dropped.
  const traced: Array<Traced> = [];
  let looked = 0;
  await unlessStopped(input.stopped, async () => {
    for (; looked < suspects.length && traced.length + unsettled < MAX_TRACED && elapsed() < TRACE_SHARE; looked += 1) {
      const raw = suspects[looked]!;
      const suspect = await placed(code, changed, raw, model.signal);
      if (suspect === null) continue;
      const trace = await traceOf(model, code, changed, suspect);
      if (trace !== null) traced.push({ suspect, ...trace });
      else if (!raw.guessed) unsettled += 1;
    }
  });
  unsettled += suspects.length - looked;

  const findings: Array<Proven> = [];
  const kept: Array<Traced> = [];
  const ordered = traced.toSorted((a, b) => a.suspect.path.localeCompare(b.suspect.path) || a.suspect.startLine - b.suspect.startLine);
  for (let at = 0; at < ordered.length; at += JUDGE_SUSPECTS) {
    const batch = ordered.slice(at, at + JUDGE_SUSPECTS);
    let verdicts: ReadonlyArray<boolean | null> = batch.map(() => null);
    // A batch whose answer fails, or its connection drops, is unsettled; what's proven stays.
    await unlessStopped(input.stopped, async () => {
      const judged = await judgeBatch(judge, code, about, batch);
      const each: Array<boolean | null> = [...(judged ?? [])];
      // A batch that gave no answer is judged again, one suspect at a time, once.
      if (judged === null) for (const one of batch) each.push((await judgeBatch(judge, code, about, [one]))?.[0] ?? null);
      verdicts = each;
    });
    for (const [index, each] of batch.entries()) {
      if (verdicts[index] === null || verdicts[index] === undefined) unsettled += 1;
      else if (verdicts[index]) {
        // One that repeats a finding at other lines is named on it, so the owner looks there too.
        const same = kept.findIndex((one) => sameCause(one, each));
        const line = each.suspect.startLine;
        const earlier = findings[same];
        if (earlier === undefined) {
          kept.push(each);
          findings.push({ title: each.suspect.title, path: each.suspect.path, startLine: line, endLine: each.suspect.endLine, body: `${each.trigger} ${each.wrongResult}` });
        } else if ((line < earlier.startLine || line > earlier.endLine) && !earlier.body.includes(`Also line ${line}.`)) findings[same] = { ...earlier, body: `${earlier.body} Also line ${line}.` };
      }
    }
  }
  unsettled += Math.max(0, findings.length - MAX_FINDINGS);
  return { findings: findings.slice(0, MAX_FINDINGS), coverage: { parts: units.length, read: read.size, unsettled, ...unreadOf(units, read) } };
}

// The suspect where it really is: in a changed file, its range inside the file and at most
// MAX_FINDING_LINES long, starting no later than it ends. Null for a place the change doesn't have.
async function placed(code: CodeReader, changed: ReadonlyArray<string>, suspect: Suspect, signal: AbortSignal): Promise<Suspect | null> {
  if (!changed.includes(suspect.path)) return null;
  const total = await code.lineCount(suspect.path, signal);
  if (total === null || suspect.startLine < 1 || suspect.startLine > total) return null;
  const endLine = Math.min(total, suspect.startLine + MAX_FINDING_LINES - 1, Math.max(suspect.startLine, suspect.endLine));
  return { ...suspect, endLine };
}

// The trace of one suspect that holds, tried a second time told why when the first didn't, or null.
async function traceOf(model: Model, code: CodeReader, changed: ReadonlyArray<string>, suspect: Suspect) {
  const near = (await code.numbered(suspect.path, suspect.startLine - TRACE_CONTEXT_LINES, suspect.endLine + TRACE_CONTEXT_LINES, model.signal)) ?? "";
  const messages = await gather(model, code, TRACE_SYSTEM, `Suspected bug in ${suspect.path}:${suspect.startLine}-${suspect.endLine}\n${suspect.title}\n${suspect.body}\n\n${suspect.path}:\n${near}`, TRACE_STEPS);
  for (const ask of [TRACE_ASK, `${TRACE_AGAIN} ${TRACE_ASK}`]) {
    const trace = await answer(model, messages, ask, Trace, false, TRACE_TOKENS);
    const own = trace._tag === "Given" ? await held(code, changed, suspect, trace.value.steps, model.signal) : null;
    if (trace._tag === "Given" && own !== null) return { trigger: trace.value.trigger, guards: trace.value.whatGuardsIt, wrongResult: trace.value.wrongResult, own };
  }
  return null;
}

// The quotes at or near the suspect's own lines of a trace that holds, or null: MIN_QUOTES different
// quotes in it are in the file near the line each names, and one of them is at or near its own lines.
async function held(code: CodeReader, changed: ReadonlyArray<string>, suspect: Suspect, steps: ReadonlyArray<typeof Step.Type>, signal: AbortSignal) {
  const found = new Map<string, Held>();
  for (const step of steps.slice(0, MAX_TRACE_STEPS)) {
    const text = squash(withoutNumbers(step.quote));
    const path = pathIn(changed, step.path, suspect.path);
    if (text.length < MIN_QUOTE_CHARS || found.has(text)) continue;
    if (await code.quoted(path, step.line, step.quote, signal)) found.set(text, { path, line: step.line });
  }
  const own = [...found.values()].filter((step) => step.path === suspect.path && step.line >= suspect.startLine - QUOTE_NEAR_LINES && step.line <= suspect.endLine + QUOTE_NEAR_LINES);
  return own.length > 0 && found.size >= MIN_QUOTES ? own : null;
}

// One judgement of `batch`, with the code of its files in view: for each suspect whether it's real,
// or null for one it left out, named twice or by a number it wasn't given. Null for the whole batch
// when it gave no answer.
async function judgeBatch(judge: Model, code: CodeReader, about: string, batch: ReadonlyArray<Traced>): Promise<ReadonlyArray<boolean | null> | null> {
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
  const messages: ReadonlyArray<ChatMessage> = [{ role: "system", content: JUDGE_SYSTEM }];
  const judged = await answer(judge, messages, `${about}\n\n${windows.join("\n\n")}\n\n${judgeAsk(listed)}`, Verdicts, true, JUDGE_TOKENS);
  if (judged._tag !== "Given") return null;
  const named = new Map<number, number>();
  for (const each of judged.value.verdicts) named.set(each.suspect, (named.get(each.suspect) ?? 0) + 1);
  return batch.map((_, index) => (named.get(index) === 1 ? (judged.value.verdicts.find((one) => one.suspect === index)?.real ?? null) : null));
}
