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
