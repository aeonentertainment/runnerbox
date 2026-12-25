import * as Schema from "effect/Schema";
import type { ModelStep } from "./fakeModelServer.ts";

// A stand-in local model's side of a review of the fixture's pull request, for the fixture server:
// it reads the change, suspects `label`, which calls toUpperCase on a runner that may be null,
// traces it through the lines it runs, and judges it real. Null for a request that isn't a review's.
const Asked = Schema.Struct({ messages: Schema.Array(Schema.Struct({ role: Schema.String, content: Schema.String })), format: Schema.optional(Schema.Unknown) });

const LABEL = { title: "label throws on a job with no runner", path: "src/queue.ts", startLine: 9, endLine: 9, body: "Labelling a job that's still waiting reads toUpperCase of a null runner." };
const STEPS = [
  { path: "src/queue.ts", line: 8, quote: "export function label(job: Job) {", says: "label takes any job, waiting ones too" },
  { path: "src/queue.ts", line: 9, quote: "return job.runner.toUpperCase();", says: "a waiting job's runner is null here" },
];

export function localReviewAnswer(body: unknown): ReadonlyArray<ModelStep> | null {
  const asked = Schema.decodeUnknownOption(Asked)(body);
  if (asked._tag === "None") return null;
  const { messages, format } = asked.value;
  const system = messages[0]?.content ?? "";
  const json = (value: unknown): ReadonlyArray<ModelStep> => [{ text: JSON.stringify(value) }];
  if (system.startsWith("You find real bugs")) {
    if (format === undefined) return messages.some((message) => message.role === "tool") ? [{ text: "Read it." }] : [{ tool: "read_file", arguments: '{"path":"src/queue.ts","startLine":1,"endLine":10}' }];
    return json({ findings: system.includes("empty, missing, malformed") && (messages[1]?.content ?? "").includes("src/queue.ts") ? [LABEL] : [] });
  }
  if (system.startsWith("You check whether one suspected bug is real")) return format === undefined ? [{ text: "Following what label runs." }] : json({ trigger: "A waiting job is labelled.", steps: STEPS, whatGuardsIt: "Nothing checks the runner first.", wrongResult: "It throws a TypeError." });
  if (system.startsWith("You check suspected bugs")) return json({ verdicts: [{ suspect: 0, follow: "label reads job.runner, which is null for a waiting job, and calls toUpperCase on it.", real: true }] });
  return null;
}
