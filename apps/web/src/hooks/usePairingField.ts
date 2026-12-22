import { ConnectionError, type PairProgress, type SshRoute } from "@runnerbox/client-runtime";
import { useRef, useState } from "react";
import { type InputRules, readCode, readFirstRunInput } from "../lib/firstRunInput.ts";
import { THIS_MACHINE } from "../lib/thisMachine.ts";
import { clearPendingPairing, pendingPairing } from "../pairingLink.ts";
import { runtime } from "../runtime.ts";
import { type PairedBy, useFirstRunPaired } from "../state/firstRunPaired.ts";

// Today's defaults for a server reached over SSH: its port there, and how to run its CLI.
export const SSH_DEFAULTS = { remotePort: "4517", serverCommand: "node ~/runnerbox/runnerbox.js" } as const;

// What a pairing goes to. `name` and `host` are what the screen calls it.
export type PairTarget =
  | { readonly kind: "ssh"; readonly route: SshRoute; readonly name: string; readonly code: string | null }
  | { readonly kind: "direct"; readonly address: string; readonly host: string; readonly code: string; readonly by: Exclude<PairedBy, "ssh"> };

// Where the field is: reading what's typed, asking for the code an address printed (a pairing
// link fills it in), or connecting, cancellable until the server has proved its key.
export type FieldPhase =
  | { readonly kind: "typing" }
  | { readonly kind: "code"; readonly address: string; readonly host: string; readonly by: Exclude<PairedBy, "ssh">; readonly fromLink: boolean }
  | { readonly kind: "connecting"; readonly target: PairTarget; readonly seen: ReadonlyArray<PairProgress>; readonly cancellable: boolean };

// The SSH options the form always had, offered only once an SSH pairing has failed.
export type SshOptions = { readonly sshPort: string; readonly remotePort: string; readonly serverCommand: string; readonly code: string };

export type Failure = { readonly message: string; readonly detail: string | null };

// A port typed in the options: a number, or undefined when it isn't one.
const portOf = (text: string) => {
  const port = Number(text.trim());
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : undefined;
};

const LABEL = (rules: InputRules) => (rules.hosted ? "web app" : "desktop");
const messageOf = (failure: unknown) => (failure instanceof Error ? failure.message : "Pairing failed.");

// A link this load opened with waits, filled in, for Enter.
const linkPhase = (): FieldPhase => {
  const link = pendingPairing();
  return link === null ? { kind: "typing" } : { kind: "code", address: link.address, host: new URL(link.address).host, by: "address", fromLink: true };
};

// Why a pairing failed, in words, from how far it got: over SSH, the code, then the server's proof.
function failureOf(target: PairTarget, seen: ReadonlyArray<PairProgress>, failure: unknown): Failure {
  const got = (step: PairProgress["step"]) => seen.some((progress) => progress.step === step);
  if (target.kind === "ssh" && target.code === null && !got("code")) return { message: `Couldn't get a pairing code from ${target.name} over SSH.`, detail: messageOf(failure) };
  if (target.kind === "direct" && target.by === "this-machine" && failure instanceof ConnectionError && failure.reason === "unreachable") {
    return { message: "Nothing answers on this machine at port 4517. Start runnerbox serve, then try again.", detail: null };
  }
  return { message: messageOf(failure), detail: null };
}

// The first-run field: what's typed, what it's taken for, and pairing with it. Rows the page found
// start a pairing here too, so the field always shows what's under way.
export function usePairingField(rules: InputRules) {
  const show = useFirstRunPaired((state) => state.show);
  const [text, setText] = useState(() => pendingPairing()?.code ?? "");
  const [phase, setPhase] = useState<FieldPhase>(linkPhase);
  const [failure, setFailure] = useState<Failure | null>(null);
  // Null until an SSH pairing fails, then the options it used, to change for the next try.
  const [options, setOptions] = useState<SshOptions | null>(null);
  const running = useRef<AbortController | null>(null);

  const start = (target: PairTarget, returnTo: FieldPhase) => {
    const controller = new AbortController();
    running.current = controller;
    setFailure(null);
    const seen: PairProgress[] = [];
    const onProgress = (progress: PairProgress) => {
      if (running.current !== controller) return;
      seen.push(progress);
      setPhase({ kind: "connecting", target, seen: [...seen], cancellable: progress.step !== "found" });
    };
    setPhase({ kind: "connecting", target, seen: [], cancellable: true });
    const watch = { onProgress, signal: controller.signal };
    const paired =
      target.kind === "ssh" ? runtime.pairSsh(target.route, target.code, LABEL(rules), watch) : runtime.pairDirect(target.address, target.code, LABEL(rules), watch);
    paired.then(
      (saved) => {
        if (running.current !== controller) return;
        running.current = null;
        clearPendingPairing();
        show(saved.environmentId, target.kind === "ssh" ? "ssh" : target.by);
      },
      (error: unknown) => {
        if (running.current !== controller) return;
        running.current = null;
        setPhase(returnTo);
        if (controller.signal.aborted) return;
        setFailure(failureOf(target, seen, error));
        if (target.kind === "ssh") {
          const { route } = target;
          setOptions((open) => open ?? { sshPort: route.sshPort === null ? "" : String(route.sshPort), remotePort: String(route.remotePort), serverCommand: route.serverCommand, code: "" });
        }
      },
    );
  };

  // Over SSH with today's defaults, or with the options once they're showing.
  const startSsh = (host: string, name: string, sshPort: number | null) => {
    const typedSshPort = options === null || options.sshPort.trim() === "" ? sshPort : portOf(options.sshPort);
    const remotePort = portOf(options?.remotePort ?? SSH_DEFAULTS.remotePort);
    if (typedSshPort === undefined || remotePort === undefined) return setFailure({ message: "Ports are whole numbers from 1 to 65535.", detail: null });
    const serverCommand = options?.serverCommand.trim() || SSH_DEFAULTS.serverCommand;
    const route: SshRoute = { kind: "ssh", host, sshPort: typedSshPort, remotePort, serverCommand };
    const code = options && options.code.trim() !== "" ? options.code.trim() : null;
    start({ kind: "ssh", route, name, code }, { kind: "typing" });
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
    const input = readFirstRunInput(text, rules);
    switch (input.kind) {
      case "ssh":
        return startSsh(input.host, input.name, input.sshPort);
      case "address":
        return askForCode(input.address, input.host, "address");
      case "code":
        return start({ kind: "direct", address: THIS_MACHINE, host: "this machine", code: input.code, by: "this-machine" }, phase);
      case "link":
        return start({ kind: "direct", address: input.address, host: input.host, code: input.code, by: "address" }, phase);
      case "empty":
      case "unknown":
        return;
    }
  };

  return {
    text,
    phase,
    failure,
    options,
    input: readFirstRunInput(text, rules),
    // Emptying the field starts over: the SSH options go, and what was found shows again.
    setText: (next: string) => {
      setText(next);
      setFailure(null);
      if (next.trim() === "") setOptions(null);
    },
    setOptions,
    commit,
    // Escape or the field's X: stops a pairing that can still stop, or steps back from the code to
    // the address it was for.
    cancel: () => {
      if (phase.kind === "connecting" && phase.cancellable) running.current?.abort();
      if (phase.kind === "code") {
        setFailure(null);
        setText(phase.by === "address" && !phase.fromLink ? phase.address : "");
        setPhase({ kind: "typing" });
      }
    },
    pickSsh: (name: string) => {
      setText(name);
      startSsh(name, name, null);
    },
    pickThisMachine: () => askForCode(THIS_MACHINE, "this machine", "this-machine"),
  };
}

export type PairingField = ReturnType<typeof usePairingField>;
