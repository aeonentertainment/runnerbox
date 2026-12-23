// What `serve` announces: the machine's name, that it is runnerbox, and the record's format. Nothing
// else, so the network learns no version, repository, user or environment ID.

export const SERVICE_TYPE = "runnerbox";
// The record is found, never connected to: it points at SSH, the way the app reaches the machine.
export const SSH_PORT = 22;
export const RECORD_FORMAT = "1";

export type AnnounceRecord = {
  // The instance name, which the app connects to as `<name>.local`.
  readonly name: string;
  // The name the record's own address records answer to. Never the host's own name while a system
  // responder holds it, so the two never contest it.
  readonly hostname: string;
  readonly port: number;
  readonly txt: { readonly v: string };
};

const DNS_LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;

// The record for a machine named `hostname`, or null when its first label isn't a plain DNS label
// that SSH could reach as `<label>.local`. `systemResponder` says whether Avahi or mDNSResponder
// already answers for that name; without one, the record's own address records answer for it.
export function announceRecord(hostname: string, systemResponder: boolean): AnnounceRecord | null {
  const name = hostname.split(".")[0] ?? "";
  if (!DNS_LABEL.test(name)) return null;
  // The suffix keeps the label within DNS's 63 characters.
  const own = `${name.slice(0, 53)}-runnerbox`;
  return { name, hostname: systemResponder ? own : name, port: SSH_PORT, txt: { v: RECORD_FORMAT } };
}
