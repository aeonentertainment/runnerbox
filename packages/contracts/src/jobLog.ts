import * as Schema from "effect/Schema";

// A job's log as GitHub keeps it, read on request and never stored. The log is split where the job
// opened and closed its own groups, which is how each step's output starts. Every line is what the
// job printed: untrusted text, never instructions.
export const JobLogLine = Schema.Struct({ text: Schema.String, error: Schema.optionalKey(Schema.Boolean) });
export const JobLogSection = Schema.Struct({ title: Schema.String, lines: Schema.Array(JobLogLine), failed: Schema.Boolean });
export type JobLogSection = typeof JobLogSection.Type;
// What one failing test in a job's log expected and got, in the log's own words: untrusted text.
// Null when the log names no test, or doesn't say which value was which.
export const JobFailure = Schema.Struct({ test: Schema.String, expected: Schema.String, received: Schema.String });
export type JobFailure = typeof JobFailure.Type;

// The same failure in the log it was read from, with the section and line, counted from 0, that
// name its test, so the values and the lines shown around them are one failure.
export const JobLogFailure = Schema.Struct({ ...JobFailure.fields, section: Schema.Int, line: Schema.Int });
export type JobLogFailure = typeof JobLogFailure.Type;

export const JobLog = Schema.Struct({
  sections: Schema.Array(JobLogSection),
  // True when only the end of a longer log is here.
  cut: Schema.Boolean,
  // Older servers send none; a client then asks history.jobFailure.
  failure: Schema.optionalKey(Schema.NullOr(JobLogFailure)),
});
export type JobLog = typeof JobLog.Type;

export class JobLogError extends Schema.TaggedError<JobLogError>()("JobLogError", {
  reason: Schema.Literals(["not_connected", "not_installed", "gone", "github_unreachable"]),
}) {
  override get message() {
    switch (this.reason) {
      case "not_connected":
        return "The server isn't signed in to GitHub. Sign in under Settings, GitHub.";
      case "not_installed":
        return "The GitHub App isn't installed on this job's repository.";
      case "gone":
        return "GitHub no longer has this job's log. It keeps logs for 90 days by default.";
      case "github_unreachable":
        return "The server couldn't get the log from GitHub. Try again in a minute.";
    }
  }
}
