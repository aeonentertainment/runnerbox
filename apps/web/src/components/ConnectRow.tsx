import { useAtomValue } from "@effect/atom-react";
import { useState } from "react";
import { answerOf } from "../lib/answer.ts";
import { runtime } from "../runtime.ts";
import { connectStatusAtom } from "../state/connect.ts";
import { LinkedEnvironments } from "./LinkedEnvironments.tsx";
import { RelaySignInForm } from "./RelaySignInForm.tsx";
import { Button } from "./ui/button.tsx";

// Runnerbox Connect on the first-run page: optional, one row. Signed in, the linked environments
// take the row's place. Sign in asks for the relay only once pressed, since no build names one yet.
// Where the platform can't sign in (the hosted page until its sign-in shell ships), it shows only
// once there's a session, so the first screen offers nothing that can't work.
export function ConnectRow() {
  const status = answerOf(useAtomValue(connectStatusAtom));
  const [asking, setAsking] = useState(false);
  const signIn = runtime.connect?.signIn;
  if (!runtime.connect || !status.data || (!status.data.signedIn && !signIn)) return null;
  return (
    <section className="flex flex-col gap-1.5">
      <h3 className="flex items-baseline gap-2.5 px-3 font-medium">
        Runnerbox Connect <span className="font-normal text-muted-foreground text-xs">optional</span>
      </h3>
      {status.data.signedIn || !signIn ? (
        <div className="px-3">
          <LinkedEnvironments signedInAt={status.data.relayUrl} />
        </div>
      ) : (
        <div className="flex flex-col gap-2.5 rounded-lg bg-accent px-3 py-2.5">
          <div className="flex items-center justify-between gap-6">
            <div className="min-w-0">
              <div className="font-medium">Reach your machines from anywhere</div>
              <p className="text-muted-foreground text-xs">Sign in to list the machines linked to you or your organization.</p>
            </div>
            {asking ? null : (
              <Button variant="outline" size="sm" onClick={() => setAsking(true)}>
                Sign in
              </Button>
            )}
          </div>
          {asking ? <RelaySignInForm signIn={signIn} autoFocus /> : null}
        </div>
      )}
    </section>
  );
}
