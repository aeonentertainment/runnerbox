// What `serve` announces: the machine's name, that it is runnerbox, and the record's format. Nothing
// else, so the network learns no version, repository, user, environment ID or address.

export const SERVICE_TYPE = "_runnerbox._tcp";
// The record is found, never connected to: it points at SSH, the way the app reaches the machine.
export const SSH_PORT = 22;
export const RECORD_FORMAT = "1";

// `name` is the instance name, which the app connects to as `<name>.local`, the name this
// machine's own mDNS responder already answers for.
export type AnnounceRecord = { readonly name: string; readonly port: number; readonly txt: { readonly v: string } };

const DNS_LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;

// The record for a machine whose responder answers for `hostname`, or null when its first label
// isn't a plain DNS label that SSH could reach as `<label>.local`, or is `localhost`, which names
// every machine.
export function announceRecord(hostname: string): AnnounceRecord | null {
  const name = hostname.split(".")[0] ?? "";
  if (!DNS_LABEL.test(name) || name.toLowerCase() === "localhost") return null;
  return { name, port: SSH_PORT, txt: { v: RECORD_FORMAT } };
}
