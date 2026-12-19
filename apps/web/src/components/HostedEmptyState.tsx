import { useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import { CheckIcon } from "lucide-react";
import { type ReactNode, useEffect } from "react";
import { answerOf } from "../lib/answer.ts";
import { appAtomRegistry } from "../rpc/atomRegistry.ts";
import { connectStatusAtom, linkedEnvironmentsAtom } from "../state/connect.ts";
import { CommandToCopy } from "./CommandToCopy.tsx";
import { ConnectAccount } from "./ConnectAccount.tsx";
import { ConnectStatusFailed } from "./ConnectStatusFailed.tsx";
import { HostedSignIn } from "./HostedSignIn.tsx";
import { LinkedEnvironments } from "./LinkedEnvironments.tsx";
import { Button } from "./ui/button.tsx";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "./ui/empty.tsx";
import { WorkspacePageHeader } from "./WorkspacePageHeader.tsx";

function SetupStep({ number, children }: { number: number; children: ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="w-2 shrink-0 pt-1 text-muted-foreground">{number}</span>
      <div className="flex min-w-0 flex-1 flex-col gap-2">{children}</div>
    </li>
  );
}

// After T3 Code's HostedEmptyState: the hosted app before it has a machine, where its deploy names
// a relay. Signing in comes first, then linking a machine to the account, which lists it here.
// Pairing by address, which needs no account, is a link under both.
export function HostedEmptyState({ relayUrl }: { relayUrl: string }) {
  const status = answerOf(useAtomValue(connectStatusAtom));
  const signedIn = status.data?.signedIn === true;
  // `runnerbox link` runs in a terminal, so coming back to this tab asks the relay again.
  useEffect(() => {
    if (!signedIn) return;
    const again = () => appAtomRegistry.refresh(linkedEnvironmentsAtom);
    window.addEventListener("focus", again);
    return () => window.removeEventListener("focus", again);
  }, [signedIn]);
  return (
    <div className="flex min-h-svh flex-col">
      <WorkspacePageHeader>
        <span className="font-semibold">Runnerbox</span>
        {/* Signed out, step 1 is the page's Sign in. */}
        {signedIn ? (
          <div className="ml-auto">
            <ConnectAccount />
          </div>
        ) : null}
      </WorkspacePageHeader>
      <Empty>
        <EmptyHeader>
          <EmptyTitle>No machine connected</EmptyTitle>
          <EmptyDescription>Runnerbox runs on your machine.</EmptyDescription>
        </EmptyHeader>
        <EmptyContent className="max-w-lg">
          <ol className="w-full space-y-4 text-left">
            <SetupStep number={1}>
              {status.isError ? (
                <ConnectStatusFailed error={status.error} />
              ) : signedIn ? (
                <p className="flex items-center gap-1.5 text-muted-foreground">
                  <CheckIcon className="size-4" />
                  Signed in
                </p>
              ) : (
                <HostedSignIn />
              )}
            </SetupStep>
            <SetupStep number={2}>
              <p>Run on your machine:</p>
              <CommandToCopy command={`runnerbox link --relay ${relayUrl}`} name="the link command" />
              {signedIn ? <LinkedEnvironments signedInAt={status.data?.relayUrl ?? null} /> : null}
            </SetupStep>
          </ol>
          <Button variant="link" size="sm" render={<Link to="/settings/connections" search />}>
            Pair by address instead
          </Button>
        </EmptyContent>
      </Empty>
    </div>
  );
}
