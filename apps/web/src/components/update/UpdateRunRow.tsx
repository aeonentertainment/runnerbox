import { CircleArrowUp } from "lucide-react";
import { useDesktopUpdates } from "../../hooks/useDesktopUpdates.ts";
import { useNow } from "../../hooks/useNow.ts";
import { cn } from "../../lib/utils.ts";
import { type AppStep, describeRow, failureOf, formatElapsed, isActive, isHandedOff, machineStatus, secondsLeft, STATUS_WORDS } from "../../lib/updateEverything.ts";
import { useServerUpdates } from "../../state/serverUpdates.ts";
import { dismissRun, type EverythingRun, restartApp, restartLater, retryFailed } from "../../state/updateEverything.ts";
import { Button } from "../ui/button.tsx";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover.tsx";

const ACTIONS = { later: ["Later", restartLater], restart: ["Restart", restartApp], retry: ["Retry", retryFailed], dismiss: ["Dismiss", dismissRun] } as const;

// The top bar's Update during a run: one line for where it is, naming a machine that's slow. Press it
// for every machine, with Later, Retry or Restart. A failure holds the app's restart, so Retry
// survives; Restart app now goes on anyway.
export function UpdateRunRow({ run }: { run: EverythingRun }) {
  const runs = useServerUpdates((state) => state.runs);
  const desktop = useDesktopUpdates();
  const machines = run.machines.map((machine) => ({ ...machine, status: machineStatus(runs[machine.environmentId]), failure: failureOf(runs[machine.environmentId]) }));
  const appStatus = desktop?.state.status;
  const app: AppStep = !run.installsApp ? "none" : appStatus === "ready" ? "ready" : appStatus === "downloading" || appStatus === "checking" ? "downloading" : "failed";
  const ticking = run.phase === "countdown" ? 1_000 : machines.some(({ status }) => isActive(status)) ? 30_000 : null;
  const now = useNow(ticking);
  const view = describeRow(run.phase, run.restartAt, machines, app, now);
  const settled = machines.every(({ status }) => isHandedOff(status));
  const held = settled && machines.some(({ status }) => status === "failed");
  const action = view.action === null ? null : ACTIONS[view.action];
  const appWords =
    run.phase === "countdown" && run.restartAt !== null
      ? `restarts in ${secondsLeft(run.restartAt, now)}s`
      : run.phase === "installing"
        ? "restarting"
        : app === "failed"
          ? (desktop?.state.message ?? "its update stopped")
          : app === "downloading"
            ? "downloading"
            : held
              ? "held"
              : "restarts after the servers";
  return (
    <Popover>
      <PopoverTrigger render={<Button variant="outline" size="sm" className={cn("max-w-72 min-w-0", view.tone === "failed" && "text-destructive")} />}>
        <CircleArrowUp />
        <span className="truncate max-sm:sr-only">
          {view.label}
          {view.elapsed ? <span className="text-warning tabular-nums"> {view.elapsed}</span> : null}
        </span>
      </PopoverTrigger>
      <PopoverPopup side="bottom" align="end" padding="compact" width="sm">
        <div className="flex flex-col gap-1 text-xs">
          {run.installsApp ? (
            <div className="flex justify-between gap-3">
              <span className="shrink-0">This app</span>
              <span className={cn("text-right", app === "failed" ? "text-destructive" : "text-muted-foreground")}>{appWords}</span>
            </div>
          ) : null}
          {machines.map((machine) => (
            <div key={machine.environmentId} className="flex min-w-0 flex-col">
              <div className="flex justify-between gap-3">
                <span className="truncate">{machine.label}</span>
                <span className={cn("shrink-0 tabular-nums", machine.status === "failed" ? "text-destructive" : machine.status === "done" ? "text-success" : "text-muted-foreground")}>
                  {STATUS_WORDS[machine.status]}
                  {isActive(machine.status) ? ` ${formatElapsed(now - machine.startedAt)}` : ""}
                </span>
              </div>
              {machine.failure ? <span className="break-words text-muted-foreground">{machine.failure}</span> : null}
            </div>
          ))}
          {held ? (
            <div className="mt-1 flex justify-end gap-1.5">
              {app === "ready" ? (
                <Button size="xs" variant="secondary" onClick={restartApp}>
                  Restart app now
                </Button>
              ) : (
                <Button size="xs" variant="ghost" onClick={dismissRun}>
                  Dismiss
                </Button>
              )}
              <Button size="xs" onClick={retryFailed}>
                Retry
              </Button>
            </div>
          ) : action ? (
            <div className="mt-1 flex justify-end">
              <Button size="xs" variant="secondary" onClick={action[1]}>
                {action[0]}
              </Button>
            </div>
          ) : null}
        </div>
      </PopoverPopup>
    </Popover>
  );
}
