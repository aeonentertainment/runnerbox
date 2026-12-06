import { useAtomValue } from "@effect/atom-react";
import { answerOf } from "../lib/answer.ts";
import { runtime } from "../runtime.ts";
import { connectStatusAtom } from "../state/connect.ts";
import { Heading } from "./Heading.tsx";
import { LinkedEnvironments } from "./LinkedEnvironments.tsx";
import { RelaySignInForm } from "./RelaySignInForm.tsx";

// Settings' Runnerbox Connect: the linked environments once signed in, and otherwise the relay to
// sign in at, where the platform can sign in.
export function ConnectSection() {
  const status = answerOf(useAtomValue(connectStatusAtom));
  const signIn = runtime.connect?.signIn;
  if (!runtime.connect || !status.data) return null;
  return (
    <div>
      <Heading>Runnerbox Connect</Heading>
      {status.data.signedIn ? <LinkedEnvironments signedInAt={status.data.relayUrl} /> : signIn ? <RelaySignInForm signIn={signIn} /> : null}
    </div>
  );
}
