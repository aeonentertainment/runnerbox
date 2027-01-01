import type { AnnouncementRenamed } from "@runnerbox/contracts";
import type { HostFacts } from "./plan.ts";

// Whether this machine's own mDNS responder answers for the host name plus a number it added on a
// conflict, as `example-2` for `example`: something on the network, often the machine's own second
// connection, already had the name. Only the host name's first label counts, ignoring case, and
// only a number from 2 with no leading zero, as Avahi and mDNSResponder number. A name that differs
// in any other way is the owner's choice, and a machine named `example-2` has nothing added.
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const ADDED = /^-(?:[2-9]|[1-9]\d{1,3})$/;

export function responderRenamed(host: Pick<HostFacts, "hostName" | "responderName" | "responder">): AnnouncementRenamed | null {
  if (host.hostName === null || host.responderName === null || host.responder === null) return null;
  const usual = host.hostName.split(".")[0]!.toLowerCase();
  const name = host.responderName.toLowerCase();
  if (!LABEL.test(usual) || !LABEL.test(name) || !name.startsWith(usual) || !ADDED.test(name.slice(usual.length))) return null;
  return { name, usual, responder: host.responder };
}
