import { useAtomValue } from "@effect/atom-react";
import { useStore } from "zustand";
import { useRelayPress } from "../hooks/useRelayPress.ts";
import { answerOf } from "../lib/answer.ts";
import { relaySignIn } from "../lib/relaySignIn.ts";
import { hostedSignIn } from "../platform/hostedSignIn.ts";
import { runtime } from "../runtime.ts";
import { connectStatusAtom } from "../state/connect.ts";
import { ConnectStatusFailed } from "./ConnectStatusFailed.tsx";
import { DefaultRelay } from "./DefaultRelay.tsx";
import { HostedSignIn } from "./HostedSignIn.tsx";
import { LinkedEnvironments } from "./LinkedEnvironments.tsx";
import { RelaySignInForm } from "./RelaySignInForm.tsx";
import { SignInNote } from "./SignInNote.tsx";
import { Button } from "./ui/button.tsx";

const SIGN_IN = relaySignIn(runtime.connect);

// Runnerbox Connect on the first-run page: optional, one row. Signed in, the linked environments
// take the row's place. On the desktop, Sign in goes straight to the relay the build names, or asks
// for one once pressed; on the hosted page it opens Clerk's sign-in for the deploy's relay.
export function ConnectRow() {
  const status = answerOf(useAtomValue(connectStatusAtom));
  const hosted = useStore(hostedSignIn, (state) => state.phase !== "off");
  const { asking, busy, error, press, close } = useRelayPress(status.data?.signedIn === true);
  const data = status.data;
  // A failed check shows on the row, over the last answer it would otherwise keep showing.
  if (!runtime.connect || (!status.isError && (!data || (!data.signedIn && !SIGN_IN && !hosted)))) return null;
  return (
    <section className="flex flex-col gap-1.5">
      <h3 className="flex items-baseline gap-2.5 px-3 font-medium">
        Runnerbox Connect <span className="font-normal text-muted-foreground text-xs">optional</span>
      </h3>
      {status.isError || !data ? (
        <div className="px-3">
          <ConnectStatusFailed error={status.error} />
        </div>
      ) : data.signedIn ? (
        <div className="px-3">
          <LinkedEnvironments signedInAt={data.relayUrl} />
        </div>
      ) : !SIGN_IN ? (
        <div className="flex flex-col gap-2.5 rounded-lg bg-accent px-3 py-2.5">
          <div className="min-w-0">
            <div className="font-medium">Reach your machines from anywhere</div>
            <p className="text-muted-foreground text-xs">Sign in to list the machines linked to you or your organization.</p>
          </div>
          <HostedSignIn />
        </div>
      ) : (
        <div className="flex flex-col gap-2.5 rounded-lg bg-accent px-3 py-2.5">
          <div className="flex items-center justify-between gap-6">
            <div className="min-w-0">
              <div className="font-medium">Reach your machines from anywhere</div>
              <p className="text-muted-foreground text-xs">Sign in to list the machines linked to you or your organization.</p>
            </div>
            {asking || SIGN_IN.relay !== null ? null : (
              <Button variant="outline" size="sm" onClick={() => press(SIGN_IN.signIn)}>
                Sign in
              </Button>
            )}
          </div>
          {asking ? <RelaySignInForm signIn={SIGN_IN.signInAt} press={press} busy={busy} autoFocus onCancel={close} /> : null}
          {!asking && SIGN_IN.relay !== null ? (
            <div className="flex flex-wrap items-center gap-x-3">
              <Button variant="outline" size="sm" disabled={busy} onClick={() => press(SIGN_IN.signIn)}>
                Sign in
              </Button>
              <DefaultRelay relay={SIGN_IN.relay} useAnother={SIGN_IN.useAnother} press={press} />
            </div>
          ) : null}
          <SignInNote busy={busy} error={error} />
        </div>
      )}
    </section>
  );
}
