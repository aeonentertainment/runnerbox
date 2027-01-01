import type { PairProgress } from "@runnerbox/client-runtime";
import { useEffect, useRef, useState } from "react";
import { type ChosenHost, readField } from "../lib/fieldReading.ts";
import { type FirstRunInput, type InputRules, readCode } from "../lib/firstRunInput.ts";
import { type Failure, pairingFailure, pointToFound } from "../lib/pairingFailure.ts";
import type { PairTarget } from "../lib/pairTarget.ts";
import { optionsAfterFailure, optionsAfterTyping, planSsh, type SshOptions } from "../lib/sshPlan.ts";
import { thisMachine } from "../platform.ts";
import { clearPendingPairing, pendingPairing } from "../pairingLink.ts";
import { runtime } from "../runtime.ts";
import { type PairedBy, useFirstRunPaired } from "../state/firstRunPaired.ts";
import { useLocalNetworkWait } from "./useLocalNetworkWait.ts";

// Where the field is: reading what's typed, asking for the code an address printed (a pairing
// link fills it in), or connecting, cancellable until the server has proved its key.
export type FieldPhase =
  | { readonly kind: "typing" }
  | { readonly kind: "code"; readonly address: string; readonly host: string; readonly by: Exclude<PairedBy, "ssh">; readonly fromLink: boolean }
  | { readonly kind: "connecting"; readonly target: PairTarget; readonly seen: ReadonlyArray<PairProgress>; readonly cancellable: boolean };

const LABEL = (rules: InputRules) => (rules.hosted ? "web app" : "desktop");
const found = (seen: ReadonlyArray<PairProgress>) => seen.some((progress) => progress.step === "found");
const sshInput = (input: FirstRunInput) => (input.kind === "ssh" ? input : null);

// A link this load opened with waits, filled in, for Enter.
const linkPhase = (): FieldPhase => {
  const link = pendingPairing();
  return link === null ? { kind: "typing" } : { kind: "code", address: link.address, host: new URL(link.address).host, by: "address", fromLink: true };
};

// The first-run field: what's typed, what it's taken for, and pairing with it. Rows the page found
// start a pairing here too, so the field always shows what's under way.
// `networkHosts`, the machines the page sees announced, are what a name that wasn't found points to.
export function usePairingField(rules: InputRules, knownHosts: ReadonlyArray<string>, networkHosts: ReadonlyArray<string> = []) {
  const { show, hold } = useFirstRunPaired.getState();
  const [text, setText] = useState(() => pendingPairing()?.code ?? "");
  const [phase, setPhase] = useState<FieldPhase>(linkPhase);
  const [failure, setFailure] = useState<Failure | null>(null);
  // Read when a pairing fails, which is after the render that started it.
  const seenOnNetwork = useRef(networkHosts);
  seenOnNetwork.current = networkHosts;
  // Null until an SSH pairing fails, then the options it used, for that host's next try.
  const [options, setOptions] = useState<SshOptions | null>(null);
  // The pairing under way, and whether it can still stop, read when Escape lands, which can be
  // before the screen has redrawn from the last step.
  const running = useRef<{ readonly controller: AbortController; cancellable: boolean } | null>(null);
  // The last pairing started, which a Local Network wait tries once more when the machine answers.
  const tried = useRef<PairTarget | null>(null);
  // The SSH reading the person chose for the text, which holds until the text changes.
  const [chosen, setChosen] = useState<ChosenHost | null>(null);
  const input = readField(text, rules, knownHosts, chosen);
  const ssh = sshInput(input);
  const plan = ssh === null ? null : planSsh(ssh, options);

  const start = (target: PairTarget, returnTo: FieldPhase) => {
    const run = { controller: new AbortController(), cancellable: true };
    running.current = run;
    tried.current = target;
    setFailure(null);
    // Saving the machine would take the app past this page before it says the pairing worked.
    hold(true);
    const seen: PairProgress[] = [];
    const onProgress = (progress: PairProgress) => {
      if (running.current !== run) return;
      seen.push(progress);
      run.cancellable = !found(seen);
      setPhase({ kind: "connecting", target, seen: [...seen], cancellable: run.cancellable });
    };
    setPhase({ kind: "connecting", target, seen: [], cancellable: true });
    const watch = { onProgress, signal: run.controller.signal };
    const paired =
      target.kind === "ssh" ? runtime.pairSsh(target.route, target.code, LABEL(rules), watch) : runtime.pairDirect(target.address, target.code, LABEL(rules), watch);
    paired.then(
      (saved) => {
        if (running.current !== run) return;
        running.current = null;
        clearPendingPairing();
        show(saved.environmentId, target.kind === "ssh" ? "ssh" : target.by);
      },
      (error: unknown) => {
        if (running.current !== run) return;
        running.current = null;
        hold(false);
        setPhase(returnTo);
        // Only a cancel that stopped it is quiet; past the server's proof nothing stops it, so any
        // failure there shows, whenever Escape was pressed.
        if (run.controller.signal.aborted && !found(seen)) return;
        const failed = pairingFailure(target, seen, error);
        setFailure(failed);
        // ssh kept off the network has nothing to do with its options, so they stay closed, as they
        // do for a name not found while the found list shows what's there instead.
        const pointing = pointToFound(failed, seenOnNetwork.current).notFound?.pointing === true;
        if (target.kind === "ssh" && failed.localNetwork === undefined && !pointing) setOptions((open) => open ?? optionsAfterFailure(target.route));
      },
    );
  };

  const localNetwork = useLocalNetworkWait(failure, () => {
    if (tried.current?.kind === "ssh") start(tried.current, { kind: "typing" });
  });

  // A relaunch for Local Network access leaves the host that was typed, which waits, filled in,
  // for Enter. It's given out once, so a second run of this effect (React's StrictMode) gets
  // nothing, and the first run's answer still lands.
  useEffect(() => {
    void runtime.localNetwork?.takeHandOff().then(
      (host) => host !== null && setText((typed) => (typed === "" ? host : typed)),
      () => undefined,
    );
  }, []);

  // Over SSH with what `planSsh` says: today's defaults, or this host's options once they show.
  const startSsh = (host: { readonly host: string; readonly name: string; readonly sshPort: number | null }, using: SshOptions | null) => {
    const planned = planSsh(host, using);
    if ("problem" in planned) return setFailure({ message: planned.problem, detail: null });
    start({ kind: "ssh", route: planned.route, name: host.name, code: planned.code }, { kind: "typing" });
  };

  const askForCode = (address: string, host: string, by: Exclude<PairedBy, "ssh">) => {
    setFailure(null);
    setText("");
    setPhase({ kind: "code", address, host, by, fromLink: false });
  };

  // Enter: what it does depends on what the field holds.
  const commit = () => {
    if (phase.kind === "connecting") return;
    if (phase.kind === "code") {
      const code = readCode(text);
      if (code === null) return setFailure({ message: "A pairing code is 20 letters and digits, as XXXXX-XXXXX-XXXXX-XXXXX.", detail: null });
      return start({ kind: "direct", address: phase.address, host: phase.host, code, by: phase.by }, phase);
    }
    switch (input.kind) {
      case "ssh":
        return startSsh(input, options);
      case "address":
        return askForCode(input.address, input.host, "address");
      case "code":
        return start({ kind: "direct", address: thisMachine, host: "this machine", code: input.code, by: "this-machine" }, phase);
      case "link":
        return start({ kind: "direct", address: input.address, host: input.host, code: input.code, by: "address" }, phase);
      case "empty":
      case "not-code":
      case "unknown":
        return;
    }
  };

  return {
    text,
    phase,
    failure: failure === null ? null : pointToFound(failure, networkHosts),
    options,
    input,
    // The SSH pairing Enter would start, for the line under the field to name.
    plan,
    // Changing the text ends a chosen reading, and the options stay only while it names their host.
    setText: (next: string) => {
      setText(next);
      setFailure(null);
      setChosen(null);
      setOptions((open) => optionsAfterTyping(open, sshInput(readField(next, rules, knownHosts, null))));
    },
    // A failure's command names the port and host tried, so changing an option ends it.
    setOptions: (next: SshOptions) => {
      setOptions(next);
      setFailure(null);
    },
    commit,
    localNetwork,
    // Quits and opens the app again with the typed host, where the desktop app on macOS can.
    reopen: runtime.localNetwork === undefined ? undefined : () => void runtime.localNetwork?.relaunch(text.trim()).catch(() => undefined),
    // Escape or the field's X: stops a pairing that can still stop, steps back from the code to the
    // address it was for, or stops waiting for Local Network access.
    cancel: () => {
      localNetwork.cancel();
      if (phase.kind === "connecting") {
        if (running.current?.cancellable) running.current.controller.abort();
        return;
      }
      if (phase.kind === "code") {
        setFailure(null);
        setText(phase.by === "address" && !phase.fromLink ? phase.address : "");
        setPhase({ kind: "typing" });
      }
    },
    // A host from the ssh config, with today's defaults; options left from another host don't apply.
    pickSsh: (name: string) => {
      setText(name);
      setChosen({ text: name, host: name, name, sshPort: null });
      setOptions(null);
      startSsh({ host: name, name, sshPort: null }, null);
    },
    // What read as a code, or nearly one, taken as the SSH host the person says it is.
    useAsHost: (host: string) => {
      setChosen({ text, host, name: host, sshPort: null });
      startSsh({ host, name: host, sshPort: null }, options);
    },
    pickThisMachine: () => askForCode(thisMachine, "this machine", "this-machine"),
  };
}

export type PairingField = ReturnType<typeof usePairingField>;
