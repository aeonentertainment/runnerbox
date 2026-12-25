import type { LocalNetworkWaitView } from "../hooks/useLocalNetworkWait.ts";
import type { Failure } from "../lib/pairingFailure.ts";
import { cn } from "../lib/utils.ts";
import { Button } from "./ui/button.tsx";

// When macOS may be keeping the app's ssh off the network: one button that opens the pane, a quiet
// wait once it's pressed, and, where `onReopen` is given, a relaunch once the person is back and
// the machine still hasn't answered.
export function LocalNetworkBlocked({ failure, wait, onReopen, className }: { failure: Failure; wait: LocalNetworkWaitView; onReopen?: (() => void) | undefined; className?: string }) {
  const { state } = wait;
  const waiting = state.kind === "waiting";
  const reopen = waiting && state.reopen && onReopen !== undefined;
  return (
    <div role="alert" className={cn("flex flex-col gap-3", className)}>
      <div className="flex flex-col gap-1">
        <p className="text-foreground">{failure.message}</p>
        <p className="text-muted-foreground text-xs">{reopen ? "No answer yet. If runnerbox is already turned on, reopen it." : failure.detail}</p>
      </div>
      <div className="flex items-center gap-3">
        {reopen ? (
          <>
            <Button size="sm" onClick={onReopen}>
              Reopen runnerbox
            </Button>
            <Button size="sm" variant="ghost-muted" onClick={wait.press}>
              Open Local Network settings
            </Button>
          </>
        ) : (
          <>
            <Button size="sm" variant={waiting ? "secondary" : "default"} onClick={wait.press}>
              Open Local Network settings
            </Button>
            {waiting ? <span className="text-muted-foreground text-xs">Waiting for access</span> : null}
          </>
        )}
      </div>
    </div>
  );
}
