import { useAtomValue } from "@effect/atom-react";
import { useState } from "react";
import { answerOf } from "../lib/answer.ts";
import { runtime } from "../runtime.ts";
import { connectStatusAtom } from "../state/connect.ts";
import { LinkedEnvironments } from "./LinkedEnvironments.tsx";
import { RelaySignInForm } from "./RelaySignInForm.tsx";
import { Button } from "./ui/button.tsx";

// Runnerbox Connect on the first-run page: optional, one row, and nothing at all where the platform
// has no Connect. Signed in, the linked environments take the row's place. Sign in asks for the
// relay only once pressed, since no build names one yet; where the platform can't sign in (the
// hosted page until its sign-in shell ships), the row says so and offers nothing.
export function ConnectRow() {
  const status = answerOf(useAtomValue(connectStatusAtom));
  const [asking, setAsking] = useState(false);
  const signIn = runtime.connect?.signIn;
  if (!runtime.connect || !status.data) return null;
  return (
    <section className="flex flex-col gap-1.5">
      <h3 className="flex items-baseline gap-2.5 px-3 font-medium">
        Runnerbox Connect <span className="font-normal text-muted-foreground text-xs">optional</span>
      </h3>
      {status.data.signedIn ? (
        <div className="px-3">
          <LinkedEnvironments signedInAt={status.data.relayUrl} />
        </div>
      ) : (
        <div className="flex flex-col gap-2.5 rounded-lg bg-accent px-3 py-2.5">
          <div className="flex items-center justify-between gap-6">
            <div className="min-w-0">
              <div className="font-medium">Reach your machines from anywhere</div>
              <p className="text-muted-foreground text-xs">
                {signIn ? "Sign in to list the machines linked to you or your organization." : "Signing in isn't available on this site yet. The desktop app can sign in."}
              </p>
            </div>
            {signIn && !asking ? (
              <Button variant="outline" size="sm" onClick={() => setAsking(true)}>
                Sign in
              </Button>
            ) : null}
          </div>
          {signIn && asking ? <RelaySignInForm signIn={signIn} autoFocus /> : null}
        </div>
      )}
    </section>
  );
}
