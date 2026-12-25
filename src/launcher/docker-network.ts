import { shellQuote } from "./docker-command.ts";

// Each slot's container, and an install's reproduce, get a Docker network of their own, because on
// one shared bridge a job reaches every neighbour's ports. Docker drops traffic between its bridge
// networks. A network is kept for the next job and takes one of Docker's address pools: the sysbox
// package every runnerbox VM installs sets them to /24s of 172.25.0.0/16, 256 networks.

const slotsLabel = (install: string) => `runnerbox.slots=${install}`;

// Creates the network unless it's there. `label` marks the ones `up` may remove.
export const networkCommand = (name: string, label?: string) =>
  `{ docker network inspect ${shellQuote(name)} >/dev/null 2>&1 || docker network create ${label ? `--label ${shellQuote(label)} ` : ""}${shellQuote(name)} >/dev/null; }`;

export const slotNetworkCommand = (install: string, name: string) => networkCommand(name, slotsLabel(install));

export const reproduceNetwork = (install: string) => `${install}-repro`;

// Removes this install's slot networks no container uses, as `up` starts and before any slot runs,
// so a slot taken out of the config doesn't keep its network. Docker won't remove one in use.
export const pruneSlotNetworksCommand = (install: string) => `docker network prune -f --filter ${shellQuote(`label=${slotsLabel(install)}`)} >/dev/null; true`;
