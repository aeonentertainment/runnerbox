import { useAtomValue } from "@effect/atom-react";
import { useRelayPress } from "../hooks/useRelayPress.ts";
import { answerOf } from "../lib/answer.ts";
import { relaySignIn } from "../lib/relaySignIn.ts";
import { runtime } from "../runtime.ts";
import { connectStatusAtom } from "../state/connect.ts";
import { DefaultRelay } from "./DefaultRelay.tsx";
import { Heading } from "./Heading.tsx";
import { LinkedEnvironments } from "./LinkedEnvironments.tsx";
import { RelaySignInForm } from "./RelaySignInForm.tsx";
import { Button } from "./ui/button.tsx";

const SIGN_IN = relaySignIn(runtime.connect);

// Settings' Runnerbox Connect: the linked environments once signed in, and otherwise a sign-in,
// where the platform can: one press to the relay the build names, or the field to name one.
export function ConnectSection() {
  const status = answerOf(useAtomValue(connectStatusAtom));
  const { asking, error, press } = useRelayPress();
  if (!runtime.connect || !status.data) return null;
  return (
    <div>
      <Heading>Runnerbox Connect</Heading>
      {status.data.signedIn ? (
        <LinkedEnvironments signedInAt={status.data.relayUrl} />
      ) : !SIGN_IN ? null : asking || SIGN_IN.relay === null ? (
        <RelaySignInForm signIn={SIGN_IN.signInAt} autoFocus={SIGN_IN.relay !== null} />
      ) : (
        <div className="flex flex-wrap items-center gap-x-3">
          <Button variant="secondary" onClick={() => press(SIGN_IN.signIn)}>
            Sign in
          </Button>
          <DefaultRelay relay={SIGN_IN.relay} useAnother={SIGN_IN.useAnother} press={press} />
          {error ? <span className="text-destructive">{error}</span> : null}
        </div>
      )}
    </div>
  );
}
