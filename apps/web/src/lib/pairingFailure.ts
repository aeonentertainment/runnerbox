import { ConnectionError, type PairProgress } from "@runnerbox/client-runtime";
import type { PairTarget } from "./pairTarget.ts";

export type Failure = { readonly message: string; readonly detail: string | null };

const messageOf = (failure: unknown) => (failure instanceof Error ? failure.message : "Pairing failed.");

// Why a pairing failed, in words, from how far it got: the code over SSH, then the server's proof.
// Before this machine's server was found, a refused connection is nothing listening, and any other
// answer is something that isn't a runnerbox server; after it, the runtime's own reason stands.
export function pairingFailure(target: PairTarget, seen: ReadonlyArray<PairProgress>, failure: unknown): Failure {
  const got = (step: PairProgress["step"]) => seen.some((progress) => progress.step === step);
  if (target.kind === "ssh" && target.code === null && !got("code")) return { message: `Couldn't get a pairing code from ${target.name} over SSH.`, detail: messageOf(failure) };
  if (target.kind === "direct" && target.by === "this-machine" && !got("found") && failure instanceof ConnectionError && failure.reason === "unreachable") {
    return failure.cause instanceof TypeError
      ? { message: "Nothing answers on this machine at port 4517. Start runnerbox serve, then try again.", detail: null }
      : { message: "Something on this machine answers at port 4517, but not as a runnerbox server.", detail: null };
  }
  return { message: messageOf(failure), detail: null };
}
