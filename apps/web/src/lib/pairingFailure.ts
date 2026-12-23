import { ConnectionError, type PairProgress } from "@runnerbox/client-runtime";
import type { PairTarget } from "./pairTarget.ts";
import { readSshFailure } from "./sshFailure.ts";

// `detail` is a line under the message, or with `verbatim` ssh's own text kept as it was printed.
// `command` is the one command that fixes it, to copy.
export type Failure = { readonly message: string; readonly detail: string | null; readonly verbatim?: boolean; readonly command?: string };

const messageOf = (failure: unknown) => (failure instanceof Error ? failure.message : "Pairing failed.");
// What ssh printed: a forward that failed carries it as its cause; a pairing code's fetch, as itself.
const sshOutputOf = (failure: unknown) => (failure instanceof ConnectionError && failure.reason === "tunnel_failed" && failure.cause instanceof Error ? failure.cause.message : messageOf(failure));

// Said under the command, for a computer SSH doesn't let in yet.
export const NOT_ALLOWED_NOTE = "Run it once in a terminal. It asks you to trust the machine and for its password. Then connect again. No SSH key yet? Run ssh-keygen first.";

// Why an SSH attempt failed, from ssh's own output, or null when it's none of the cases read here.
export function sshPairingFailure(name: string, route: { readonly host: string; readonly sshPort: number | null }, failure: unknown): Failure | null {
  const read = readSshFailure(sshOutputOf(failure), route);
  if (read.kind === "not_allowed") return { message: `This computer isn't allowed into ${name} yet.`, detail: NOT_ALLOWED_NOTE, command: read.command };
  if (read.kind === "changed_key") return { message: `SSH refused ${name}: its host key isn't the one this computer knows.`, detail: read.warning, verbatim: true };
  return null;
}

// Why a pairing failed, in words, from how far it got: the code over SSH, then the server's proof.
// Before this machine's server was found, a page can't tell nothing listening from another service
// that sends no CORS headers, so both read as no runnerbox server there; after it, the runtime's
// own reason stands.
export function pairingFailure(target: PairTarget, seen: ReadonlyArray<PairProgress>, failure: unknown): Failure {
  const got = (step: PairProgress["step"]) => seen.some((progress) => progress.step === step);
  if (target.kind === "ssh") {
    const ssh = sshPairingFailure(target.name, target.route, failure);
    if (ssh !== null) return ssh;
    if (target.code === null && !got("code")) return { message: `Couldn't get a pairing code from ${target.name} over SSH.`, detail: lastLine(messageOf(failure)) };
  }
  if (target.kind === "direct" && target.by === "this-machine" && !got("found") && failure instanceof ConnectionError && failure.reason === "unreachable") {
    return { message: "No runnerbox server answers on this machine at port 4517. Start runnerbox serve, then try again.", detail: null };
  }
  return { message: target.kind === "ssh" ? lastLine(messageOf(failure)) : messageOf(failure), detail: null };
}

// ssh's last line, which says what ended it, as the page showed before reading its whole output.
const lastLine = (text: string) => text.trim().split(/\r?\n/).at(-1) ?? text;
