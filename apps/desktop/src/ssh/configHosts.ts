import { isSshHost } from "@runnerbox/client-runtime";

// The most names offered, so a generated config of thousands of hosts can't flood the page.
const MOST = 50;

// The host names an ssh config's `Host` lines give, in order, once each: the aliases a person
// connects to by name. Patterns (`*`, `?`) and negations (`!`) aren't names, and nothing else in the
// file is read, so no `HostName`, user, key or `Include` leaves this function.
export function configHosts(config: string): ReadonlyArray<string> {
  const names = new Set<string>();
  for (const line of config.split(/\r?\n/)) {
    // A keyword and its arguments, split by spaces or one `=`, as ssh_config(5) has it.
    const match = /^\s*host(?:\s*=\s*|\s+)(.*)$/i.exec(line);
    if (match === null) continue;
    for (const [, quoted, bare] of match[1]!.matchAll(/"([^"]*)"|(\S+)/g)) {
      const name = quoted ?? bare!;
      // A comment ends the line.
      if (bare?.startsWith("#")) break;
      if (/[*?!]/.test(name) || !isSshHost(name)) continue;
      names.add(name);
      if (names.size === MOST) return [...names];
    }
  }
  return [...names];
}
