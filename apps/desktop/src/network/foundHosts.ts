import { isSshHost } from "@runnerbox/client-runtime";

// What the OS's DNS-SD browser says about `_runnerbox._tcp`, read as SSH host names. Anyone on the
// network can announce anything, so only an instance name that is one plain DNS label becomes a
// host, as `<name>.local`, and nothing else from the record is kept: no TXT, port or address.

export const SERVICE_TYPE = "_runnerbox._tcp";
// The most machines listed, so a flood of announcements can't flood the page.
export const MOST = 20;

export type BrowseEvent = { readonly kind: "add" | "remove"; readonly instance: string; readonly where: string };

const DNS_LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;

// The host to SSH to for an announced instance name, or null for one that isn't a plain label.
export function hostFor(instance: string) {
  if (!DNS_LABEL.test(instance)) return null;
  const host = `${instance.toLowerCase()}.local`;
  return isSshHost(host) ? host : null;
}

// One line of `dns-sd -B`: "20:48:33.185  Add  2  4 local.  _runnerbox._tcp.  example". The
// instance name is the rest of the line, spaces and all.
export function readDnsSdLine(line: string): BrowseEvent | null {
  const match = /^\S+\s+(Add|Rmv)\s+\d+\s+(-?\d+)\s+local\.\s+_runnerbox\._tcp\.\s+(.+)$/.exec(line.trimEnd());
  if (match === null) return null;
  return { kind: match[1] === "Add" ? "add" : "remove", where: match[2]!, instance: match[3]! };
}

// One line of `avahi-browse --parsable --no-db-lookup`: "+;eth0;IPv4;example;_runnerbox._tcp;local".
// Avahi escapes a `;` or `\` in a name as `\DDD`, which no plain label holds, so those names drop.
export function readAvahiLine(line: string): BrowseEvent | null {
  const fields = line.trimEnd().split(";");
  if (fields.length !== 6 || fields[4] !== SERVICE_TYPE || fields[5] !== "local" || (fields[0] !== "+" && fields[0] !== "-")) return null;
  return { kind: fields[0] === "+" ? "add" : "remove", where: `${fields[1]}/${fields[2]}`, instance: fields[3]! };
}

// The hosts announced now: a host stays while any interface or protocol still announces it, and
// past MOST further names are ignored until one goes.
export function foundHosts() {
  const seen = new Map<string, Set<string>>();
  return {
    apply(event: BrowseEvent) {
      const host = hostFor(event.instance);
      if (host === null) return false;
      const where = seen.get(host);
      if (event.kind === "add") {
        if (where === undefined) {
          if (seen.size >= MOST) return false;
          seen.set(host, new Set([event.where]));
          return true;
        }
        where.add(event.where);
        return false;
      }
      if (where === undefined || !where.delete(event.where)) return false;
      if (where.size === 0) seen.delete(host);
      return where.size === 0;
    },
    hosts: (): ReadonlyArray<string> => [...seen.keys()].sort(),
  };
}
