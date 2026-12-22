import { useEffect, useState } from "react";
import { THIS_MACHINE } from "../lib/thisMachine.ts";
import { runtime } from "../runtime.ts";

// How long the page waits for a server on this machine; loopback answers or refuses at once.
const LOOK_MS = 1500;

export type FoundMachines = { readonly thisMachine: { readonly serverVersion: string } | null; readonly sshHosts: ReadonlyArray<string> };

// What the first-run page can know without asking anyone for anything: whether a runnerbox server
// on this machine proves itself on its usual port, asked with no credential, again each time the
// window comes back (as after starting it in a terminal); and, on the desktop app, the host names
// in the ssh config, none of which is contacted.
export function useFoundMachines({ thisMachine, sshConfig }: { thisMachine: boolean; sshConfig: boolean }): FoundMachines {
  const [local, setLocal] = useState<FoundMachines["thisMachine"]>(null);
  const [sshHosts, setSshHosts] = useState<ReadonlyArray<string>>([]);
  useEffect(() => {
    if (!thisMachine) return;
    let live = true;
    const look = () => void runtime.lookFor(THIS_MACHINE, LOOK_MS).then((found) => live && setLocal(found));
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
  return { thisMachine: local, sshHosts };
}
