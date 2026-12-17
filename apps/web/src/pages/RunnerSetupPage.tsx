import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { PageBar } from "../components/PageBar.tsx";
import { PageBody } from "../components/PageBody.tsx";
import { AdminCommand } from "../components/setup/AdminCommand.tsx";
import { SetupChecklist } from "../components/setup/SetupChecklist.tsx";
import { Button } from "../components/ui/button.tsx";
import { useActiveEnvironment } from "../hooks/useEnvironment.ts";
import { setupHeadline } from "../lib/setupWords.ts";
import { capabilitiesAtom } from "../state/connections.ts";
import { machineSetupAtom } from "../state/machineSetup.ts";

// Whether the machine this window points at is ready to host runnerbox's VM, as a checklist of the
// server's own setup check, with the one command that applies every root fix. It checks when the
// page opens and when asked; nothing here runs a fix.
export function RunnerSetupPage() {
  const environmentId = useActiveEnvironment().environment?.environmentId ?? "";
  const available = useAtomValue(capabilitiesAtom(environmentId)).machineSetup;
  const result = useAtomValue(machineSetupAtom(environmentId));
  const recheck = useAtomRefresh(machineSetupAtom(environmentId));
  const status = Option.getOrNull(AsyncResult.value(result));
  const checking = result.waiting || AsyncResult.isInitial(result);
  const bar = (
    <PageBar title="Set up" width="readable" parent={{ to: "/runners", label: "Runners" }}>
      {available ? (
        <Button variant="outline" size="xs" disabled={checking} onClick={recheck}>
          {checking ? "Checking" : "Check again"}
        </Button>
      ) : null}
    </PageBar>
  );
  const body = (() => {
    if (!available) return <p className="text-muted-foreground">The setup check is for a device the owner paired, on a server new enough to have it. Update it under Settings, About.</p>;
    if (AsyncResult.isFailure(result) && status === null) return <p className="text-destructive">The check didn't finish. Check again.</p>;
    if (status === null) return <p className="text-muted-foreground">Checking this machine. It takes a few seconds.</p>;
    // A check that failed after one that finished keeps the last report, said to be older.
    const failed = AsyncResult.isFailure(result) ? <p className="text-destructive">The last check didn't finish. This is the one before.</p> : null;
    if (status._tag === "unsupported") return <>{failed}<p>{status.detail}</p></>;
    return (
      <>
        {failed}
        <p className="text-[15px] leading-relaxed">{setupHeadline(status.report)}</p>
        {status.rootFixes ? <AdminCommand rootFixes={status.rootFixes} /> : null}
        <SetupChecklist steps={status.report.steps} userFixes={status.userFixes} />
      </>
    );
  })();
  return (
    <>
      {bar}
      <PageBody className="gap-8">{body}</PageBody>
    </>
  );
}
