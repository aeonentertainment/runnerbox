// The rows the first-run page lists, in order after this machine: runnerbox machines on the
// network, then the ssh config's hosts. A config host that names a found machine, as `example` or
// `example.local`, is one row, the config's, since its settings are what ssh will use.
export type HostRow = { readonly host: string; readonly from: "network" | "config" | "both" };

export function foundRows(networkHosts: ReadonlyArray<string>, sshHosts: ReadonlyArray<string>): ReadonlyArray<HostRow> {
  const local = (name: string) => (name.toLowerCase().endsWith(".local") ? name.toLowerCase() : `${name.toLowerCase()}.local`);
  const configNames = new Set(sshHosts.map(local));
  const found = new Set(networkHosts.map((host) => host.toLowerCase()));
  return [
    ...networkHosts.filter((host) => !configNames.has(host.toLowerCase())).map((host): HostRow => ({ host, from: "network" })),
    ...sshHosts.map((host): HostRow => ({ host, from: found.has(local(host)) ? "both" : "config" })),
  ];
}
