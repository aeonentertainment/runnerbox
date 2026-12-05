import { useAtomValue } from "@effect/atom-react";
import { isConnectRouteThrough, linkOrganization, pinConflict } from "@runnerbox/client-runtime";
import { Input } from "./ui/input.tsx";
import { Button } from "./ui/button.tsx";
import { useState } from "react";
import { useStore } from "zustand";
import { answerOf } from "../lib/answer.ts";
import { appAtomRegistry } from "../rpc/atomRegistry.ts";
import { runtime } from "../runtime.ts";
import { signOut } from "../signOut.ts";
import { useOwnerName } from "../hooks/useOwnerName.ts";
import { connectStatusAtom, linkedEnvironmentsAtom } from "../state/connect.ts";
import { usePreferences } from "../state/preferences.ts";
import { Heading } from "./Heading.tsx";
import { PinConflictNotice } from "./PinConflictNotice.tsx";


// Runnerbox Connect: sign in once, then reach any environment linked to the same account, or to an
// organization it belongs to, through its managed tunnel. What a session bought this way may do is
// the machine's to say, from the account's role there.
export function ConnectSection() {
  const connect = runtime.connect;
  const environments = useStore(runtime.store, (state) => state.environments);
  const setActive = usePreferences((state) => state.setActive);
  const [relayUrl, setRelayUrl] = useState("");
  const [error, setError] = useState<string | null>(null);
  // The link being added, which can take a while as a saved environment's key is confirmed.
  const [adding, setAdding] = useState<string | null>(null);
  const status = answerOf(useAtomValue(connectStatusAtom));
  const linked = answerOf(useAtomValue(linkedEnvironmentsAtom));
  const { ownerName } = useOwnerName();
  if (!connect || !status.data) return null;
  const { relayUrl: signedInAt } = status.data;
  const signIn = connect.signIn;
  // A new status asks for the linked environments again.
  const refresh = () => appAtomRegistry.refresh(connectStatusAtom);
  const attempt = (run: () => Promise<unknown>) => {
    setError(null);
    run().then(refresh, (failure: unknown) => setError(failure instanceof Error ? failure.message : "That didn't work."));
  };

  return (
    <div>
      <Heading>Runnerbox Connect</Heading>
      {status.data.signedIn ? (
        <>
          <div className="flex items-baseline gap-3 pb-1">
            <span className="text-muted-foreground">Signed in at {status.data.relayUrl}</span>
            <Button variant="ghost-muted" size="xs" onClick={() => attempt(signOut)}>Sign out</Button>
          </div>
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
        </>
      ) : signIn ? (
        <form
          className="flex items-center gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            attempt(() => signIn(relayUrl.trim()));
          }}
        >
          <Input className="w-80" value={relayUrl} placeholder="https://relay.example.com" onChange={(event) => setRelayUrl(event.target.value)} />
          <Button type="submit" variant="secondary">Sign in</Button>
        </form>
      ) : null}
      {error ? <p className="pt-1 text-destructive">{error}</p> : null}
    </div>
  );
}
