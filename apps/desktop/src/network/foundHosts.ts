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

// One line of `dns-sd -B`, in its exact columns ("%s  %-4s %8X %3d %-20s %-20s %s"):
// "20:48:33.185  Add        2   4 local.               _runnerbox._tcp.     example". The instance
// name is the rest of the line, spaces and all. An hour before 10 starts with a space. A name holding
// a newline could still forge a whole line, which could list or drop only what announcing that name
// directly could.
const DNS_SD_LINE = /^[ \d]\d:\d\d:\d\d\.\d{3}  (Add|Rmv) (.{8}) (.{3}) local\. {14} _runnerbox\._tcp\. {4} (.+)$/;
export function readDnsSdLine(line: string): BrowseEvent | null {
  const match = DNS_SD_LINE.exec(line);
  // The flags in hex and the interface index, each right-aligned in its column.
  if (match === null || !/^ *[0-9A-F]+$/.test(match[2]!) || !/^ *-?\d+$/.test(match[3]!)) return null;
  return { kind: match[1] === "Add" ? "add" : "remove", where: match[3]!.trim(), instance: match[4]! };
}

// One line of `avahi-browse --parsable --no-db-lookup`: "+;eth0;IPv4;example;_runnerbox._tcp;local".
// Avahi escapes a `;` or `\` in a name as `\DDD`, which no plain label holds, so those names drop.
export function readAvahiLine(line: string): BrowseEvent | null {
  const fields = line.trimEnd().split(";");
  if (fields.length !== 6 || fields[4] !== SERVICE_TYPE || fields[5] !== "local" || (fields[0] !== "+" && fields[0] !== "-")) return null;
  return { kind: fields[0] === "+" ? "add" : "remove", where: `${fields[1]}/${fields[2]}`, instance: fields[3]! };
}

// The hosts announced now: a host stays while any spelling of its name is still announced on any
// interface or protocol, and past MOST further names are ignored until one goes.
export function foundHosts() {
  const seen = new Map<string, Set<string>>();
  return {
    apply(event: BrowseEvent) {
      const host = hostFor(event.instance);
      if (host === null) return false;
      const where = seen.get(host);
      // `Example` and `example` are one host, each announcement its own.
      const one = JSON.stringify([event.where, event.instance]);
      if (event.kind === "add") {
        if (where === undefined) {
          if (seen.size >= MOST) return false;
          seen.set(host, new Set([one]));
          return true;
        }
        where.add(one);
        return false;
      }
      if (where === undefined || !where.delete(one)) return false;
      if (where.size === 0) seen.delete(host);
      return where.size === 0;
    },
    hosts: (): ReadonlyArray<string> => [...seen.keys()].sort(),
  };
}
