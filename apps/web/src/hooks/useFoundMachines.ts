import { useEffect, useState } from "react";
import { thisMachine as thisMachineAddress } from "../platform.ts";
import { runtime } from "../runtime.ts";

// How long the page waits for a server on this machine; loopback answers or refuses at once.
const LOOK_MS = 1500;

export type FoundMachines = {
  readonly thisMachine: { readonly serverVersion: string } | null;
  readonly sshHosts: ReadonlyArray<string>;
  // Runnerbox machines announcing themselves on the local network, as `<name>.local`.
  readonly networkHosts: ReadonlyArray<string>;
};

// What the first-run page can know without asking anyone for anything: whether a runnerbox server
// on this machine (the one that served this page, or else on its usual port) proves itself, asked with no credential, again each time the
// window comes back (as after starting it in a terminal); and, on the desktop app, the host names
// in the ssh config and the runnerbox machines announcing themselves on the network while the page
// is open, none of which is contacted.
export function useFoundMachines({ thisMachine, sshConfig, network }: { thisMachine: boolean; sshConfig: boolean; network: boolean }): FoundMachines {
  const [local, setLocal] = useState<FoundMachines["thisMachine"]>(null);
  const [sshHosts, setSshHosts] = useState<ReadonlyArray<string>>([]);
  const [networkHosts, setNetworkHosts] = useState<ReadonlyArray<string>>([]);
  useEffect(() => {
    if (!thisMachine) return;
    let live = true;
    const look = () => void runtime.lookFor(thisMachineAddress, LOOK_MS).then((found) => live && setLocal(found));
    look();
    window.addEventListener("focus", look);
    return () => {
      live = false;
      window.removeEventListener("focus", look);
    };
  }, [thisMachine]);
  useEffect(() => {
    if (!sshConfig || !runtime.sshConfigHosts) return;
    let live = true;
    // An unreadable config offers nothing; typing the host still works.
    runtime.sshConfigHosts().then(
      (names) => live && setSshHosts(names),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [sshConfig]);
  useEffect(() => {
    if (!network || !runtime.browseNetwork) return;
    // A refused Local Network permission, or no browser, lists nothing here; the typed field still works.
    return runtime.browseNetwork(setNetworkHosts);
  }, [network]);
  return { thisMachine: local, sshHosts, networkHosts };
}
