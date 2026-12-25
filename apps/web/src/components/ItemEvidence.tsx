import { type InboxItem, stepLabel } from "@runnerbox/contracts";
import { formatAge, formatDuration, formatMiB, formatMiBOf } from "../lib/format.ts";
import { Heading } from "./Heading.tsx";

const conclusionMark = (conclusion: string | null) =>
  conclusion === "success" ? <span className="text-success">✓</span> : conclusion === "failure" || conclusion === "timed_out" ? <span className="text-destructive">✕</span> : <span className="text-muted-foreground">○</span>;

// Everything an item was decided from, so it can be checked rather than trusted. It sits collapsed
// under the item's three sections. Its tables are as wide as their text, so a figure sits by its label.
export function ItemEvidence({ item }: { item: InboxItem }) {
  const { steps, attempts, machine, launcher, breakdown } = item.evidence;
  return (
    <div className="flex flex-col text-[13px]" data-slot="evidence">
      {breakdown.length > 0 ? (
        <>
          <Heading>Where</Heading>
          <table className="w-fit">
            <tbody>
              {breakdown.map((part) => (
                <tr key={part.label}>
                  <td className="pr-6">{part.label}</td>
                  <td className="pr-3 text-right tabular-nums">{part.count}</td>
                  <td className="text-muted-foreground">{part.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      ) : null}
      {steps.length > 0 ? (
        <>
          <Heading>Steps, this attempt</Heading>
          <table className="w-fit">
            <tbody>
              {steps.map((step) => (
                <tr key={step.name} className={step.conclusion === "failure" ? "text-destructive" : step.conclusion === "skipped" ? "text-muted-foreground" : ""}>
                  <td className="pr-6">{stepLabel(step.name)}</td>
                  <td className="pr-6 text-right tabular-nums">{formatDuration(step.ms)}</td>
                  <td className="text-muted-foreground tabular-nums">{step.typicalMs === null ? "" : `usually ${formatDuration(step.typicalMs)}`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      ) : null}
      {attempts.length > 0 ? (
        <>
          <Heading>{item.kind === "no_runner" ? "Jobs that waited" : attempts.some((attempt) => attempt.headSha !== null) ? "Attempts on this commit" : "Attempts in this run"}</Heading>
          <table className="w-fit">
            <tbody>
              {attempts.map((attempt) => (
                <tr key={attempt.jobId}>
                  <td className="pr-2">{conclusionMark(attempt.conclusion)}</td>
                  <td className="pr-3">{item.kind === "no_runner" ? attempt.conclusion : `#${attempt.runId}${attempt.attempt > 1 ? ` attempt ${attempt.attempt}` : ""}`}</td>
                  <td className="pr-6 text-muted-foreground">{attempt.runnerType}</td>
                  <td className="pr-3 text-right text-muted-foreground tabular-nums">{formatDuration(attempt.durationMs)}</td>
                  <td className="text-right text-muted-foreground">{formatAge(attempt.startedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      ) : null}
      {machine ? (
        <>
          <Heading>Machine during the job, {machine.samples} samples</Heading>
          <table className="w-fit">
            <tbody>
              <tr><td className="pr-4 text-muted-foreground">VM lowest available</td><td>{machine.vmTotalMiB && machine.vmLowMiB !== null ? <>{formatMiBOf(machine.vmLowMiB, machine.vmTotalMiB).part}<span className="text-muted-foreground"> of {formatMiBOf(machine.vmLowMiB, machine.vmTotalMiB).whole}</span></> : formatMiB(machine.vmLowMiB)}</td></tr>
              <tr><td className="pr-4 text-muted-foreground">VM swap peak</td><td>{formatMiB(machine.vmSwapPeakMiB)}</td></tr>
              <tr><td className="pr-4 text-muted-foreground">Host lowest available</td><td>{formatMiB(machine.hostLowMiB)}</td></tr>
            </tbody>
          </table>
        </>
      ) : null}
      {launcher.length > 0 ? (
        <>
          <Heading>Launcher</Heading>
          <table className="w-fit font-mono text-[11.5px] text-muted-foreground">
            <tbody>
              {launcher.map((event) => (
                <tr key={`${event.startedAt}${event.event}`}>
                  <td className="pr-6">{event.event === "runner" ? `runner exit ${event.exitCode ?? "lost SSH"}${event.released ? `, released for ${event.released}` : ""}` : event.event === "memory_wait" ? `memory wait, slot ${event.slot}` : `image build ${event.ok ? "ok" : "failed"}`}</td>
                  <td className="pr-3 text-right">{formatDuration(event.durationMs)}</td>
                  <td className="text-right">{formatAge(event.startedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      ) : null}
    </div>
  );
}
