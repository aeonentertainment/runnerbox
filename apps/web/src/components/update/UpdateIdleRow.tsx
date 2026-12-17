import { CircleArrowUp } from "lucide-react";
import { useState } from "react";
import { APP_VERSION, useUpdatePlan } from "../../hooks/useUpdatePlan.ts";
import { summary } from "../../lib/updateEverything.ts";
import { updateEverything } from "../../state/updateEverything.ts";
import { Button } from "../ui/button.tsx";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip.tsx";
import { UpdateEverythingDialog } from "./UpdateEverythingDialog.tsx";

// The top bar's Update before a run: what it would update, on hover, and the confirmation on click.
// When only this app has an update, and nothing is skipped, it restarts into it straight away.
export function UpdateIdleRow() {
  const [open, setOpen] = useState(false);
  const { target, plan, installsApp, appReady, install } = useUpdatePlan(open);
  if (target === null || plan === null) return null;
  // A server whose version isn't known yet may well be current, so it isn't counted until it says.
  const behind = [...plan.servers, ...plan.checking.filter((server) => server.from !== null)];
  if (behind.length === 0 && !appReady && !open) return null;
  const onlyApp = behind.length === 0 && plan.skipped.length === 0;
  const label = onlyApp ? "Restart to update" : summary(behind.length, installsApp);
  const confirm = () => {
    setOpen(false);
    updateEverything(target, plan.servers, installsApp);
  };
  return (
    <>
      <Tooltip>
        <TooltipTrigger render={<Button variant="outline" size="sm" onClick={() => (onlyApp ? void install?.() : setOpen(true))} />}>
          <CircleArrowUp /> <span className="max-lg:sr-only">{label}</span>
        </TooltipTrigger>
        <TooltipPopup side="bottom" hidden={onlyApp}>
          <div className="grid grid-cols-[auto_auto] gap-x-3 text-xs">
            {behind.map((server) => (
              <span key={server.environmentId} className="contents">
                <span>{server.label}</span>
                <span className="text-muted-foreground">
                  {server.from} → {target}
                </span>
              </span>
            ))}
            {installsApp && !onlyApp ? (
              <>
                <span>This app</span>
                <span className="text-muted-foreground">
                  {APP_VERSION} → {target}, last
                </span>
              </>
            ) : null}
          </div>
        </TooltipPopup>
      </Tooltip>
      <UpdateEverythingDialog open={open} onOpenChange={setOpen} target={target} plan={plan} appFrom={installsApp ? APP_VERSION : null} onConfirm={confirm} />
    </>
  );
}
