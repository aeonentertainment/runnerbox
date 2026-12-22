import { MonitorIcon, ServerIcon } from "lucide-react";
import type { FoundMachines } from "../../hooks/useFoundMachines.ts";
import type { PairingField } from "../../hooks/usePairingField.ts";
import { Button } from "../ui/button.tsx";
import { ConnectFoundRow } from "./ConnectFoundRow.tsx";
import { FoundRow } from "./FoundRow.tsx";

// What the app found without asking anyone, most likely first: a server answering on this machine,
// the hosts named in the ssh config, then Runnerbox Connect. A host from the config carries no
// state, since none is contacted until it's picked.
export function FoundList({ found, field, connect }: { found: FoundMachines; field: PairingField; connect: boolean }) {
  return (
    <ul aria-label="Found" className="flex flex-col gap-2">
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
      {found.sshHosts.map((name) => (
        <FoundRow
          key={name}
          icon={<ServerIcon />}
          title={name}
          detail="From your SSH config"
          action={
            <Button data-first-run-nav variant="secondary" size="sm" aria-label={`Connect to ${name}`} onClick={() => field.pickSsh(name)}>
              Connect
            </Button>
          }
        />
      ))}
      {connect ? <ConnectFoundRow /> : null}
    </ul>
  );
}
