import type { PairingField } from "../../hooks/usePairingField.ts";
import { Input } from "../ui/input.tsx";

// The SSH settings the pairing form always had, shown once pairing with the defaults has failed.
// Enter in any of them tries again.
export function SshOptions({ field }: { field: PairingField }) {
  const { options, setOptions } = field;
  if (options === null) return null;
  const fields = [
    { id: "sshPort", label: "SSH port", value: options.sshPort, placeholder: "from ~/.ssh/config, or 22", mono: false },
    { id: "remotePort", label: "Server port there", value: options.remotePort, placeholder: undefined, mono: false },
    { id: "serverCommand", label: "Server command", value: options.serverCommand, placeholder: undefined, mono: false },
    { id: "code", label: "Pairing code", value: options.code, placeholder: "fetched over SSH if empty", mono: true },
  ] as const;
  return (
    <div className="grid grid-cols-[max-content_minmax(0,1fr)] items-center gap-x-3 gap-y-1.5 px-0.5">
      {fields.map((option) => (
        <div key={option.id} className="contents">
          <label htmlFor={`ssh-${option.id}`} className="text-muted-foreground">
            {option.label}
          </label>
          <Input
            id={`ssh-${option.id}`}
            size="sm"
            font={option.mono ? "mono" : "default"}
            value={option.value}
            placeholder={option.placeholder}
            onChange={(event) => setOptions({ ...options, [option.id]: event.target.value })}
          />
        </div>
      ))}
    </div>
  );
}
