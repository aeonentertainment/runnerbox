import { useAtomValue } from "@effect/atom-react";
import { isConnectRouteThrough, linkOrganization, pinConflict } from "@runnerbox/client-runtime";
import { useState } from "react";
import { useStore } from "zustand";
import { useOwnerName } from "../hooks/useOwnerName.ts";
import { answerOf } from "../lib/answer.ts";
import { hostedSignIn } from "../platform/hostedSignIn.ts";
import { appAtomRegistry } from "../rpc/atomRegistry.ts";
import { runtime } from "../runtime.ts";
import { signOut } from "../signOut.ts";
import { connectStatusAtom, linkedEnvironmentsAtom, linkUsageAtom } from "../state/connect.ts";
import { usePreferences } from "../state/preferences.ts";
import { ClerkMount } from "./ClerkMount.tsx";
import { LinkUsageMeters } from "./LinkUsageMeters.tsx";
import { PinConflictNotice } from "./PinConflictNotice.tsx";
import { Button } from "./ui/button.tsx";

// Signed in to Runnerbox Connect at `signedInAt`: the environments linked to the account, or to an
// organization it belongs to, under each owner's usage against its cap, each added through its
// managed tunnel with one click. What a session
// bought this way may do is the machine's to say, from the account's role there.
export function LinkedEnvironments({ signedInAt }: { signedInAt: string | null }) {
  const environments = useStore(runtime.store, (state) => state.environments);
  const setActive = usePreferences((state) => state.setActive);
  const [error, setError] = useState<string | null>(null);
  // The link being added, which can take a while as a saved environment's key is confirmed.
  const [adding, setAdding] = useState<string | null>(null);
  const linked = answerOf(useAtomValue(linkedEnvironmentsAtom));
  // On the hosted page, Clerk's own organization switcher and account window.
  const clerk = useStore(hostedSignIn, (state) => (state.phase === "ready" ? state : null));
  const { ownerName } = useOwnerName();
  // A new status asks for the linked environments again. Each owner's usage stays: only a machine's
  // `runnerbox link` or `unlink` changes it, never anything here.
  const attempt = (run: () => Promise<unknown>) => {
    setError(null);
    run().then(
      () => appAtomRegistry.refresh(connectStatusAtom),
      (failure: unknown) => setError(failure instanceof Error ? failure.message : "That didn't work."),
    );
  };

  return (
    <>
      <div className="flex items-center gap-3 pb-1">
        <span className="text-muted-foreground">
          Signed in at {signedInAt}
          {clerk === null ? null : ", in"}
        </span>
        {clerk === null ? null : (
          <>
            <ClerkMount mount={clerk.mountOrganizationSwitcher} />
            {/* The account window's Billing tab may change the person's plan, so their usage is asked again. */}
            <Button variant="ghost-muted" size="xs" onClick={() => clerk.openAccount("account", () => appAtomRegistry.refresh(linkUsageAtom(null)))}>Account</Button>
          </>
        )}
        <Button variant="ghost-muted" size="xs" onClick={() => attempt(signOut)}>Sign out</Button>
      </div>
      {linked.data === undefined ? null : <LinkUsageMeters environments={linked.data.environments} />}
      {linked.data?.environments.length === 0 ? <p className="text-muted-foreground">No environments linked to this account. On a machine, run runnerbox link.</p> : null}
      {linked.data?.organizationsUnavailable ? <p className="text-muted-foreground">Organizations are unavailable right now, so only your own environments are listed.</p> : null}
      <table className="border-collapse">
        <tbody>
          {(linked.data?.environments ?? []).map((environment) => {
            const organization = linkOrganization(environment);
            const saved = environments.find((candidate) => candidate.environmentId === environment.environmentId);
            const added = saved?.routes.some((route) => isConnectRouteThrough(route, organization)) === true;
            // One machine can be linked under more than one owner, so the row is the link's.
            const rowKey = `${organization?.id ?? "personal"}/${environment.environmentId}`;
            return (
              <tr key={rowKey}>
                <td className="py-0.5 pr-4">{environment.label}</td>
                <td className="py-0.5 pr-4 text-muted-foreground">{new URL(environment.httpBaseUrl).host}</td>
                <td className="py-0.5 pr-4 text-muted-foreground">{ownerName(organization)}</td>
                <td className="py-0.5 pr-4 text-muted-foreground">{environment.role ?? ""}</td>
                <td className="py-0.5">
                  {saved !== undefined && pinConflict(saved, environment) ? (
                    <PinConflictNotice saved={saved} linkLabel={environment.label} linkedBy={organization === undefined ? "linked to your account" : `linked under ${ownerName(organization)}`} />
                  ) : added ? (
                    <span className="text-muted-foreground">added</span>
                  ) : (
                    <Button
                      variant="secondary"
                      size="xs"
                      disabled={adding !== null}
                      onClick={() => {
                        setAdding(rowKey);
                        attempt(() =>
                          runtime
                            .addConnectRoute(environment, signedInAt!)
                            .then((added) => added && setActive(added.environmentId))
                            .finally(() => setAdding(null)),
                        );
                      }}
                    >
                      {adding === rowKey ? "Adding" : "Add"}
                    </Button>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {error ? <p className="pt-1 text-destructive">{error}</p> : null}
    </>
  );
}
