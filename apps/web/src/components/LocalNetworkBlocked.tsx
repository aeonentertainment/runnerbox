import type { LocalNetworkWaitView } from "../hooks/useLocalNetworkWait.ts";
import type { Failure } from "../lib/pairingFailure.ts";
import { cn } from "../lib/utils.ts";
import { Button } from "./ui/button.tsx";

// When macOS may be keeping the app's ssh from a machine, which may also just be off: one button that
// opens the pane, a quiet wait once it's pressed, and, where `onReopen` is given, a relaunch beside
// it once the person is back and the machine still hasn't answered. Open never moves.
export function LocalNetworkBlocked({ failure, wait, onReopen, className }: { failure: Failure; wait: LocalNetworkWaitView; onReopen?: (() => void) | undefined; className?: string }) {
  const { waits, phase } = wait.state;
  const name = failure.localNetwork?.name ?? "the machine";
  const reopen = phase === "reopen" && onReopen !== undefined;
  const waiting = phase === "waiting" || phase === "reopen";
  const detail = reopen
    ? `Still no answer. Check that ${name} is on. If runnerbox is already allowed, reopen it.`
    : phase === "unopened"
      ? "System Settings didn't open. Open it, then Privacy & Security, Local Network."
      : waits
        ? `If ${name} is on, allow runnerbox in Local Network settings. It then connects by itself.`
        : `If ${name} is on, allow runnerbox in Local Network settings, then connect again.`;
  return (
    <div role="alert" className={cn("flex flex-col gap-3", className)}>
      <div className="flex flex-col gap-1">
        <p className="text-foreground">{failure.message}</p>
        <p className="text-muted-foreground text-xs">{detail}</p>
      </div>
      <div className="flex items-center gap-3">
        <Button size="sm" variant={waiting ? "secondary" : "default"} onClick={wait.press}>
          Open Local Network settings
        </Button>
        {reopen ? (
          <Button size="sm" onClick={onReopen}>
            Reopen runnerbox
          </Button>
        ) : waiting ? (
          <span className="text-muted-foreground text-xs">Waiting for {name} to answer</span>
        ) : null}
      </div>
    </div>
  );
}
