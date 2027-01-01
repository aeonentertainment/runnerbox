import { ConnectionError, type PairProgress, type SshRoute } from "@runnerbox/client-runtime";
import type { PairTarget } from "./pairTarget.ts";
import { copyIdCommand, readSshFailure, sshCommand } from "./sshFailure.ts";

// What the page says: the message, a line under it (`mono` when it's a command's own words),
// a command to copy, and a line after the command. `localNetwork` names the machine when macOS may
// have kept the app's ssh off the network: the screen then has words of its own, and its settings.
export type Failure = {
  readonly message: string;
  readonly detail: string | null;
  readonly mono?: boolean;
  readonly command?: string;
  readonly after?: string;
  readonly localNetwork?: { readonly name: string };
  // The host ssh couldn't find by name, and once `pointToFound` has, that the page points to the
  // machines it sees on the network.
  readonly notFound?: { readonly host: string; readonly pointing?: true };
};

const messageOf = (failure: unknown) => (failure instanceof Error ? failure.message : "Pairing failed.");
// What ssh refused with: a forward that failed carries it as its cause; a pairing code's fetch, as itself.
const sshOutputOf = (failure: unknown) => (failure instanceof ConnectionError && failure.reason === "tunnel_failed" && failure.cause instanceof Error ? failure.cause.message : messageOf(failure));
// The runnerbox.js a server command names, or the whole command when it names none.
const pathIn = (serverCommand: string) => /\S+\.[cm]?js\b/.exec(serverCommand)?.[0] ?? serverCommand;

// Why an SSH attempt failed, in the app's own words for each case main told apart. Only a command
// that ran there and failed shows a line of its own. `fetching` says it failed while asking for a
// pairing code, which the message names.
export function sshPairingFailure(name: string, route: Pick<SshRoute, "host" | "sshPort" | "serverCommand">, failure: unknown, fetching: boolean): Failure {
  const read = readSshFailure(sshOutputOf(failure));
  switch (read.kind) {
    case "unknown_host":
    case "denied":
      return {
        message: `This computer isn't allowed into ${name} yet.`,
        detail: `Run this in a terminal, then connect again. ${name} gets the password you type, so only do this if you know it.`,
        command: copyIdCommand(route),
        // ssh refuses a key with a passphrase without a word about it, so that's always offered.
        after: `${route.host.includes("@") ? "" : `Different user there? Type user@${route.host} above. `}No SSH key yet? Run ssh-keygen first. Key has a passphrase? Run ssh-add.`,
      };
    case "changed_key":
      return { message: `${name} isn't the machine this computer knew.`, detail: "Someone may be pretending to be it. Don't connect unless you know why it changed." };
    case "too_many_keys":
      return { message: `${name} was offered too many SSH keys.`, detail: "Name the one it takes in ~/.ssh/config, with IdentityFile and IdentitiesOnly yes." };
    case "jump_host":
      return { message: `SSH couldn't get through to ${name}.`, detail: "Check the jump host in ~/.ssh/config." };
    case "unresolved":
      return { message: `No machine called ${name} was found.`, detail: "Check the name, and that the machine is on and on this network.", notFound: { host: route.host } };
    case "refused":
      return { message: `${name} isn't taking SSH connections.`, detail: "Turn on SSH there, or check the port." };
    case "unreachable":
      return { message: `Couldn't reach ${name}. It may be off, or on another network.`, detail: null };
    // macOS answers a machine that's off and a refused Local Network access alike, so both stay said.
    case "local_network":
      return {
        message: `Couldn't reach ${name}. It may be off, or macOS is keeping runnerbox off your network.`,
        detail: null,
        localNetwork: { name },
      };
    case "closed":
      return { message: `${name} closed the SSH connection.`, detail: null };
    case "timed_out":
      return { message: `${name} took too long to answer over SSH.`, detail: null };
    case "no_program":
      return { message: `${name} couldn't run the server command.`, detail: `A program in "${route.serverCommand}" wasn't found there. Use its full path in Server command.` };
    case "no_runnerbox":
      return { message: `runnerbox wasn't found at ${pathIn(route.serverCommand)} on ${name}.`, detail: "Set it up there, or change the path in Server command." };
    case "other":
      return { message: `SSH couldn't connect to ${name}.`, detail: "To see why, run this in a terminal:", command: sshCommand(route) };
    case "remote":
    case "app":
      return fetching ? { message: `Couldn't get a pairing code from ${name} over SSH.`, detail: read.line || null, mono: true } : { message: read.line || "SSH failed.", detail: null };
  }
}

// A name ssh couldn't find, and the app couldn't find as the same machine under another, while the
// page sees other machines on the network: the words point to them, in the found list under it.
export function pointToFound(failure: Failure, networkHosts: ReadonlyArray<string>): Failure {
  if (failure.notFound === undefined) return failure;
  const typed = failure.notFound.host.slice(failure.notFound.host.lastIndexOf("@") + 1).toLowerCase();
  if (!networkHosts.some((host) => host.toLowerCase() !== typed)) return failure;
  return { ...failure, detail: "Check the name, or pick one of the machines below.", notFound: { ...failure.notFound, pointing: true } };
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
