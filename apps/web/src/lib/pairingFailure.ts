import { ConnectionError, type PairProgress } from "@runnerbox/client-runtime";
import type { PairTarget } from "./pairTarget.ts";
import { readSshFailure } from "./sshFailure.ts";

// What the page says: the message, a line under it (`mono` when it's ssh's or a server's own words),
// a command to copy, and a line after the command.
export type Failure = { readonly message: string; readonly detail: string | null; readonly mono?: boolean; readonly command?: string; readonly after?: string };

const messageOf = (failure: unknown) => (failure instanceof Error ? failure.message : "Pairing failed.");
// What ssh refused with: a forward that failed carries it as its cause; a pairing code's fetch, as itself.
const sshOutputOf = (failure: unknown) => (failure instanceof ConnectionError && failure.reason === "tunnel_failed" && failure.cause instanceof Error ? failure.cause.message : messageOf(failure));
// The host without a user, for the line that says how to name one.
const bareHost = (host: string) => host.slice(host.lastIndexOf("@") + 1);

// Why an SSH attempt failed, in the app's own words for each case main told apart. `fetching` says
// it failed while asking for a pairing code, which the line names.
export function sshPairingFailure(name: string, route: { readonly host: string; readonly sshPort: number | null }, failure: unknown, fetching: boolean): Failure {
  const read = readSshFailure(sshOutputOf(failure), route);
  switch (read.kind) {
    case "not_allowed":
      return {
        message: `This computer isn't allowed into ${name} yet.`,
        detail: "Only for a machine you know: it gets the password you type. Run this in a terminal, then connect again.",
        command: read.command,
        after: `Different user there? Type user@${bareHost(route.host)} above. No SSH key yet? Run ssh-keygen first.`,
      };
    case "changed_key":
      return {
        message: `This isn't the machine this computer knew as ${name}.`,
        detail: "Someone may be pretending to be it. Don't connect unless you know why it changed. To see ssh's own warning, run this in a terminal:",
        command: read.command,
      };
    case "jump_host":
      return { message: `The machine SSH goes through to reach ${name} didn't let this computer in.`, detail: read.line || null, mono: true };
    case "local_network":
      return { message: "macOS may be keeping runnerbox off your local network.", detail: "Allow runnerbox in System Settings, Privacy & Security, Local Network, then connect again.", after: read.line };
    case "other":
      return fetching ? { message: `Couldn't get a pairing code from ${name} over SSH.`, detail: read.line || null, mono: true } : { message: read.line || "SSH failed.", detail: null };
  }
}

// Why a pairing failed, in words, from how far it got: the code over SSH, then the server's proof.
// Before this machine's server was found, a page can't tell nothing listening from another service
// that sends no CORS headers, so both read as no runnerbox server there; after it, the runtime's
// own reason stands.
export function pairingFailure(target: PairTarget, seen: ReadonlyArray<PairProgress>, failure: unknown): Failure {
  const got = (step: PairProgress["step"]) => seen.some((progress) => progress.step === step);
  if (target.kind === "ssh") {
    // ssh runs twice: once for the code, when none was typed, and once for the forward.
    const fetching = target.code === null && !got("code");
    if (fetching || (failure instanceof ConnectionError && failure.reason === "tunnel_failed")) return sshPairingFailure(target.name, target.route, failure, fetching);
  }
  if (target.kind === "direct" && target.by === "this-machine" && !got("found") && failure instanceof ConnectionError && failure.reason === "unreachable") {
    return { message: "No runnerbox server answers on this machine at port 4517. Start runnerbox serve, then try again.", detail: null };
  }
  return { message: messageOf(failure), detail: null };
}
