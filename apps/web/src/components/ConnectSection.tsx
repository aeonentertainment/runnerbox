import { useAtomValue } from "@effect/atom-react";
import { useRelayPress } from "../hooks/useRelayPress.ts";
import { answerOf } from "../lib/answer.ts";
import { relaySignIn } from "../lib/relaySignIn.ts";
import { runtime } from "../runtime.ts";
import { connectStatusAtom } from "../state/connect.ts";
import { ConnectStatusFailed } from "./ConnectStatusFailed.tsx";
import { DefaultRelay } from "./DefaultRelay.tsx";
import { Heading } from "./Heading.tsx";
import { HostedSignIn } from "./HostedSignIn.tsx";
import { LinkedEnvironments } from "./LinkedEnvironments.tsx";
import { RelaySignInForm } from "./RelaySignInForm.tsx";
import { SignInNote } from "./SignInNote.tsx";
import { Button } from "./ui/button.tsx";

const SIGN_IN = relaySignIn(runtime.connect);

// Settings' Runnerbox Connect: the linked environments once signed in, and otherwise a sign-in:
// on the desktop, one press to the relay the build names, or the field to name one; on the hosted
// page, Clerk's sign-in for the deploy's relay.
export function ConnectSection() {
  const status = answerOf(useAtomValue(connectStatusAtom));
  const { asking, busy, error, press, close } = useRelayPress(status.data?.signedIn === true);
  const data = status.data;
  // A failed check shows here, over the last answer it would otherwise keep showing.
  if (!runtime.connect || (!data && !status.isError)) return null;
  return (
    <div>
      <Heading>Runnerbox Connect</Heading>
      {status.isError || !data ? (
        <ConnectStatusFailed error={status.error} />
      ) : data.signedIn ? (
        <LinkedEnvironments signedInAt={data.relayUrl} />
      ) : !SIGN_IN ? (
        <HostedSignIn />
      ) : (
        <div className="flex flex-col gap-1.5">
          {SIGN_IN.relay === null ? (
            <RelaySignInForm signIn={SIGN_IN.signInAt} press={press} busy={busy} />
          ) : asking ? (
            <RelaySignInForm signIn={SIGN_IN.signInAt} press={press} busy={busy} autoFocus onCancel={close} />
          ) : (
            <div className="flex flex-wrap items-center gap-x-3">
              <Button variant="secondary" disabled={busy} onClick={() => press(SIGN_IN.signIn)}>
                Sign in
              </Button>
              <DefaultRelay relay={SIGN_IN.relay} useAnother={SIGN_IN.useAnother} press={press} />
            </div>
          )}
          <SignInNote busy={busy} error={error} />
        </div>
      )}
    </div>
  );
}
