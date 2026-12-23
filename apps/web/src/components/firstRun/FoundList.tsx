import { MonitorIcon, ServerIcon, WifiIcon } from "lucide-react";
import { useMemo } from "react";
import type { FoundMachines } from "../../hooks/useFoundMachines.ts";
import type { PairingField } from "../../hooks/usePairingField.ts";
import { useSteadyList } from "../../hooks/useSteadyList.ts";
import { foundRows } from "../../lib/foundRows.ts";
import { Button } from "../ui/button.tsx";
import { ConnectFoundRow } from "./ConnectFoundRow.tsx";
import { FoundRow } from "./FoundRow.tsx";

const DETAIL = { network: "On your network", config: "From your SSH config", both: "On your network, in your SSH config" } as const;

// What the app found without asking anyone, most likely first: a server answering on this machine,
// runnerbox machines announcing themselves on the network, the hosts named in the ssh config, then
// Runnerbox Connect. A host carries no state, since none is contacted until it's picked. Machines
// come and go as they're found, but never while the pointer or focus is on the list.
export function FoundList({ found, field, connect }: { found: FoundMachines; field: PairingField; connect: boolean }) {
  const rows = useMemo(() => foundRows(found.networkHosts, found.sshHosts), [found.networkHosts, found.sshHosts]);
  const { shown, hold } = useSteadyList(rows);
  return (
    <ul aria-label="Found" className="flex flex-col gap-2" {...hold}>
      {found.thisMachine === null ? null : (
        <FoundRow
          icon={<MonitorIcon />}
          title="This machine"
          detail={`runnerbox ${found.thisMachine.serverVersion} is running`}
          action={
            <Button data-first-run-nav variant="secondary" size="sm" aria-label="Connect to this machine" onClick={field.pickThisMachine}>
              Connect
            </Button>
          }
        />
      )}
      {shown.map((row) => (
        <FoundRow
          key={row.host}
          icon={row.from === "config" ? <ServerIcon /> : <WifiIcon />}
          title={row.host}
          detail={DETAIL[row.from]}
          action={
            <Button data-first-run-nav variant="secondary" size="sm" aria-label={`Connect to ${row.host}`} onClick={() => field.pickSsh(row.host)}>
              Connect
            </Button>
          }
        />
      ))}
      {connect ? <ConnectFoundRow /> : null}
    </ul>
  );
}
