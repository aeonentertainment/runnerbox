// The rows the first-run page lists, in order after this machine: runnerbox machines on the
// network, then the ssh config's hosts. A name both have, as `example` or `example.local`, is the
// config's row alone: its settings are what ssh will use, and they may lead to another machine.
export type HostRow = { readonly host: string; readonly from: "network" | "config" };

export function foundRows(networkHosts: ReadonlyArray<string>, sshHosts: ReadonlyArray<string>): ReadonlyArray<HostRow> {
  const local = (name: string) => (name.toLowerCase().endsWith(".local") ? name.toLowerCase() : `${name.toLowerCase()}.local`);
  const configNames = new Set(sshHosts.map(local));
  return [
    ...networkHosts.filter((host) => !configNames.has(host.toLowerCase())).map((host): HostRow => ({ host, from: "network" })),
    ...sshHosts.map((host): HostRow => ({ host, from: "config" })),
  ];
}
