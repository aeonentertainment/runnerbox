import { RPC_METHODS, type RpcMethod } from "@runnerbox/contracts";
import { CheckIcon, MinusIcon } from "lucide-react";
import { useEffect } from "react";
import { useStore } from "zustand";
import { useMay } from "../../hooks/useMay.ts";
import { runtime } from "../../runtime.ts";
import { type PairedBy, useFirstRunPaired } from "../../state/firstRunPaired.ts";
import { usePreferences } from "../../state/preferences.ts";
import { Button } from "../ui/button.tsx";

const HOW: Record<PairedBy, string> = {
  ssh: "Paired over SSH.",
  address: "Paired by address.",
  "this-machine": "Paired with the server on this machine.",
};

// What the session may do, each line held only where it may call every method named.
const GRANTS: ReadonlyArray<{ readonly words: string; readonly methods: ReadonlyArray<RpcMethod> }> = [
  { words: "See runs, runners and reviews", methods: [RPC_METHODS.historyRuns, RPC_METHODS.runnersState, RPC_METHODS.reviewsRead] },
  { words: "Start threads and reviews", methods: [RPC_METHODS.threadsCreate, RPC_METHODS.reviewsStart] },
  { words: "Update the server and change limits", methods: [RPC_METHODS.serverUpdate, RPC_METHODS.reviewsSetLimits] },
];

// The first-run page's last screen: the machine is saved, how it was paired, and what this
// session may do there, from the scopes it holds. Opening it is the one thing to do next.
export function PairedDone({ environmentId, by }: { environmentId: string; by: PairedBy }) {
  const label = useStore(runtime.store, (state) => state.environments.find((environment) => environment.environmentId === environmentId)?.label);
  const may = useMay(environmentId);
  const done = useFirstRunPaired((state) => state.done);
  const setActive = usePreferences((state) => state.setActive);
  const open = () => {
    setActive(environmentId);
    done();
  };
  // Forgotten meanwhile, as from Settings, there's nothing to say is connected.
  useEffect(() => {
    if (label === undefined) done();
  }, [label, done]);
  if (label === undefined) return null;
  return (
    <div className="flex flex-col items-center gap-6 text-center">
      <span aria-hidden className="grid size-14 place-items-center rounded-full bg-success/14 text-success">
        <CheckIcon className="size-6.5" strokeWidth={2.4} />
      </span>
      <div className="flex flex-col gap-2">
        <h2 className="break-words font-semibold text-[27px] leading-tight tracking-[-0.025em] max-sm:text-[23px]">{label} is connected</h2>
        <p className="text-muted-foreground">{HOW[by]} From here you can:</p>
      </div>
      <ul className="flex flex-col gap-2 text-left">
        {GRANTS.map((grant) => {
          const allowed = grant.methods.every(may);
          return (
            <li key={grant.words} className="grid grid-cols-[1rem_minmax(0,1fr)] items-center gap-2.5">
              {allowed ? <CheckIcon aria-hidden className="size-4 text-foreground" /> : <MinusIcon aria-hidden className="size-4 text-muted-foreground" />}
              <span className={allowed ? undefined : "text-muted-foreground"}>
                {allowed ? null : <span className="sr-only">Not allowed: </span>}
                {grant.words}
              </span>
            </li>
          );
        })}
      </ul>
      <Button size="lg" autoFocus className="px-5.5" onClick={open}>
        Open {label}
      </Button>
    </div>
  );
}
