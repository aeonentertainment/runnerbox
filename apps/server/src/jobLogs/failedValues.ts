import type { JobLog, JobLogFailure } from "@runnerbox/contracts";

// The line that names the test whose failure follows it.
const NAMES: ReadonlyArray<RegExp> = [
  // node:test and Vitest, as `✖ name (12.3ms)` or `× name 12ms`.
  /^\s*[✖×✕] (.+?)(?: \(?\d+(?:\.\d+)? ?m?s\)?)?$/,
  // Vitest's report, as ` FAIL  file.test.ts > group > name`.
  /^\s*FAIL\s+\S+ > (?:.+ > )?(.+)$/,
  // Jest's, as `● group › name`.
  /^\s*● (?:.+ › )?(.+)$/,
  // Go, as `--- FAIL: TestName (0.01s)`.
  /^\s*--- FAIL: (\S+)/,
];
// Vitest says both on one line.
const BOTH = /^\s*AssertionError: expected (.+?) to (?:be|equal|deeply equal|strictly equal) (.+?)(?: \/\/ .*)?$/;
const EXPECTED = /^\s*expected\s*: ?(.+?),?$/i;
const RECEIVED = /^\s*(?:received|actual)\s*: ?(.+?),?$/i;
const MAX_CHARS = 120;
// A test's two values are printed within this many lines of its name, past a stack trace.
const REACH = 40;

// The first failing test in a job's log that says what it expected and what it got, as node:test,
// Vitest, Jest and Go's testify print them. A runner that prints only a left and a right value, as
// Rust's and pytest do, doesn't say which was expected, so it gives nothing, as does a long value,
// which is better read in the log.
export function failedValues(log: Pick<JobLog, "sections">): JobLogFailure | null {
  for (const [section, { lines }] of log.sections.entries()) {
    let found: { test: string; at: number; expected?: string | undefined; received?: string | undefined } | null = null;
    for (const [at, { text }] of lines.entries()) {
      const name = NAMES.map((pattern) => pattern.exec(text)?.[1]?.trim()).find((each) => each !== undefined);
      if (name !== undefined) {
        // node:test's heading over its summary, which isn't a test.
        found = name === "failing tests:" ? null : { test: name.slice(0, 300), at };
        continue;
      }
      if (found === null || at - found.at > REACH) continue;
      const both = BOTH.exec(text);
      found.received ??= both?.[1] ?? RECEIVED.exec(text)?.[1];
      found.expected ??= both?.[2] ?? EXPECTED.exec(text)?.[1];
      const { test, expected, received } = found;
      if (expected === undefined || received === undefined) continue;
      if (expected.length <= MAX_CHARS && received.length <= MAX_CHARS && expected !== received) return { test, expected, received, section, line: found.at };
      found = null;
    }
  }
  return null;
}
