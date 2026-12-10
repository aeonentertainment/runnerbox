import * as Schema from "effect/Schema";

// What `runnerbox setup check` reports for a machine, as the core's SetupStep. `fixable` names the
// fix `runnerbox setup fix` runs; `manual` is advice only a person can act on.
export const SetupVerdict = Schema.Literals(["ok", "fixable", "manual", "skipped", "failed"]);
export type SetupVerdict = typeof SetupVerdict.Type;

export const SetupCheck = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  verdict: SetupVerdict,
  detail: Schema.optionalKey(Schema.String),
  fix: Schema.optionalKey(Schema.Struct({ id: Schema.String, sudo: Schema.Boolean })),
});
export type SetupCheck = typeof SetupCheck.Type;

export const SetupStep = Schema.Struct({ id: Schema.String, title: Schema.String, checks: Schema.Array(SetupCheck) });
export type SetupStep = typeof SetupStep.Type;

// The machine is ready when nothing is fixable or failed.
export const SetupReport = Schema.Struct({ ready: Schema.Boolean, steps: Schema.Array(SetupStep) });
export type SetupReport = typeof SetupReport.Type;

// Who uses the host's CPU now, in cores, from cgroup v2: each VM, system service and the owner's
// own services, the busiest first, then what none of them accounts for.
export const CpuUser = Schema.Struct({
  name: Schema.String,
  kind: Schema.Literals(["vm", "service", "user-service", "session", "rest"]),
  cores: Schema.Number,
});
export type CpuUser = typeof CpuUser.Type;

// Every fix the check names that needs root, as one command a person runs on the machine:
// `runnerbox setup fix --needed`, which checks again and runs them under one sudo. `script` is
// what it would run as root now, built by the server from its own fixed scripts, to read first.
// `unavailable` is a machine the fixes can't be built for, such as an unusual username, and why.
export const RootFixes = Schema.Union([
  Schema.TaggedStruct("command", { command: Schema.String, script: Schema.String, fixes: Schema.Array(Schema.String) }),
  Schema.TaggedStruct("unavailable", { reason: Schema.String, fixes: Schema.Array(Schema.String) }),
]);
export type RootFixes = typeof RootFixes.Type;

// A fix that runs as the owner, without sudo, and the command that runs it.
export const UserFix = Schema.Struct({ id: Schema.String, command: Schema.String });
export type UserFix = typeof UserFix.Type;

// The setup check as the app shows it. `unsupported` is a machine the checks and fixes aren't
// written for, such as a Mac, with the server's words for why.
export const MachineSetupStatus = Schema.Union([
  Schema.TaggedStruct("unsupported", { detail: Schema.String }),
  Schema.TaggedStruct("checked", { report: SetupReport, rootFixes: Schema.NullOr(RootFixes), userFixes: Schema.Array(UserFix) }),
]);
export type MachineSetupStatus = typeof MachineSetupStatus.Type;
