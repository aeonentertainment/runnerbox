import { useAtomValue } from "@effect/atom-react";
import { CloudIcon } from "lucide-react";
import { useRelayPress } from "../../hooks/useRelayPress.ts";
import { answerOf } from "../../lib/answer.ts";
import { relaySignIn } from "../../lib/relaySignIn.ts";
import { runtime } from "../../runtime.ts";
import { connectStatusAtom } from "../../state/connect.ts";
import { ConnectStatusFailed } from "../ConnectStatusFailed.tsx";
import { DefaultRelay } from "../DefaultRelay.tsx";
import { LinkedEnvironments } from "../LinkedEnvironments.tsx";
import { RelaySignInForm } from "../RelaySignInForm.tsx";
import { Button } from "../ui/button.tsx";
import { FoundRow } from "./FoundRow.tsx";

const SIGN_IN = relaySignIn(runtime.connect);

// A Connect session is granted by the machine's own table for the person's role there, never
// `access:write`, which only pairing by address or SSH gives.
const LIMIT = "A sign-in can watch runs and runners. Updating the server and changing limits need SSH or an address.";

// Runnerbox Connect among what the first-run page found, where the platform can sign in (the
// desktop app). Signed in, the linked machines take the row's place. Sign in goes straight to the
// relay the build names, or asks for one. The browser has the sign-in until it finishes or the
// desktop app gives up on it; nothing here can stop it sooner, but the rest of the page stays usable.
export function ConnectFoundRow() {
  const status = answerOf(useAtomValue(connectStatusAtom));
  const { asking, busy, error, press, close } = useRelayPress(status.data?.signedIn === true);
  const data = status.data;
  if (!runtime.connect || !SIGN_IN || (!status.isError && !data)) return null;
  if (status.isError || !data) {
    return (
      <FoundRow icon={<CloudIcon />} title="Runnerbox Connect" detail="The sign-in couldn't be checked">
        <ConnectStatusFailed error={status.error} />
      </FoundRow>
    );
  }
  if (data.signedIn) {
    return (
      <li className="flex flex-col gap-1.5 px-1 pt-2">
        <span className="font-medium">Runnerbox Connect</span>
        <LinkedEnvironments signedInAt={data.relayUrl} />
      </li>
    );
  }
  return (
    <FoundRow
      icon={<CloudIcon />}
      title="Runnerbox Connect"
      detail={busy ? "Waiting for your browser" : "Machines linked to you or your team"}
      action={
        asking || busy ? null : (
          <Button data-first-run-nav variant="secondary" size="sm" onClick={() => press(SIGN_IN.signIn)}>
            Sign in
          </Button>
        )
      }
    >
      {/* Its Cancel only closes the field, so it goes while a sign-in runs, which it couldn't stop. */}
      {asking && !busy ? (
        <div className="pl-12.5">
          <RelaySignInForm signIn={SIGN_IN.signInAt} press={press} busy={busy} autoFocus onCancel={close} />
        </div>
      ) : null}
      {!asking && !busy && SIGN_IN.relay !== null && SIGN_IN.useAnother !== null ? (
        <div className="flex flex-wrap items-center gap-x-3 pl-12.5 text-[13px]">
          <DefaultRelay relay={SIGN_IN.relay} useAnother={SIGN_IN.useAnother} press={press} />
        </div>
      ) : null}
      {error ? <p className="pl-12.5 text-destructive">{error}</p> : null}
      <p className="pl-12.5 text-[13px] text-muted-foreground">{LIMIT}</p>
    </FoundRow>
  );
}
