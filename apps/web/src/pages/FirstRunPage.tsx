import packageJson from "../../package.json" with { type: "json" };
import { type KeyboardEvent, useState } from "react";
import { CatalogProblem } from "../components/CatalogProblem.tsx";
import { ConnectField } from "../components/firstRun/ConnectField.tsx";
import { FoundList } from "../components/firstRun/FoundList.tsx";
import { PairedDone } from "../components/firstRun/PairedDone.tsx";
import { SetUpMachine } from "../components/firstRun/SetUpMachine.tsx";
import { HostedEmptyState } from "../components/HostedEmptyState.tsx";
import { Button } from "../components/ui/button.tsx";
import { WorkspacePageHeader } from "../components/WorkspacePageHeader.tsx";
import { useFoundMachines } from "../hooks/useFoundMachines.ts";
import { usePairingField } from "../hooks/usePairingField.ts";
import { firstRun } from "../lib/firstRun.ts";
import { releaseRepository } from "../lib/serverUpdate.ts";
import { platformChoice } from "../platform.ts";
import { useFirstRunPaired } from "../state/firstRunPaired.ts";
import { useServedPairing } from "../state/servedPairing.ts";

const PAGE = firstRun(platformChoice);
const REPOSITORY = releaseRepository(import.meta.env.RUNNERBOX_RELEASE_REPO);
// Where a release's own docs say how to give the server an HTTPS address, for the hosted page.
const HTTPS_DOCS =
  REPOSITORY !== null && packageJson.version !== "0.0.0" ? `https://github.com/${REPOSITORY}/blob/v${packageJson.version}/docs/web-setup.md#putting-serve-behind-https` : null;

const SUBTITLE = PAGE.input.ssh ? "A host you can SSH to, an address, or a pairing code." : "An address, or a pairing code from the server on this machine.";

// What the app shows before it has an environment. A hosted deploy that names a relay opens on
// signing in to it.
export function FirstRunPage() {
  const { relayUrl } = platformChoice;
  return relayUrl === undefined ? <ConnectMachine /> : <HostedEmptyState relayUrl={relayUrl} />;
}

// Up and down move between the field and the found rows' actions, in the order they show.
function moveFocus(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  if (!(event.target instanceof HTMLElement) || !event.target.matches("[data-first-run-nav]")) return;
  const stops = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-first-run-nav]")];
  const next = stops[stops.indexOf(event.target) + (event.key === "ArrowDown" ? 1 : -1)];
  if (next === undefined) return;
  event.preventDefault();
  next.focus();
}

// One field that takes whatever the person has, and under it what the app found without asking.
// Nothing here needs an account. A hosted page with no relay reaches a server only at an HTTPS
// address, so it says so and takes that alone.
function ConnectMachine() {
  const paired = useFirstRunPaired((state) => state.paired);
  const found = useFoundMachines({ thisMachine: PAGE.input.thisMachine, sshConfig: PAGE.sshConfig, network: PAGE.network });
  const field = usePairingField(PAGE.input, found.sshHosts, found.networkHosts);
  const [settingUp, setSettingUp] = useState(false);
  const connecting = field.phase.kind === "connecting" ? field.phase : null;
  const anything = found.thisMachine !== null || found.sshHosts.length > 0 || found.networkHosts.length > 0 || PAGE.connect === "sign-in";
  const served = useServedPairing();
  const name = served.state === "pairing" ? "this machine" : connecting === null ? null : connecting.target.kind === "ssh" ? connecting.target.name : connecting.target.host;
  return (
    <div className="flex min-h-svh flex-col">
      <WorkspacePageHeader>
        <span className="font-semibold">Runnerbox</span>
      </WorkspacePageHeader>
      <main className="mx-auto flex w-full max-w-md flex-1 flex-col px-4 pt-[max(2rem,12svh)] pb-8" onKeyDown={moveFocus}>
        {paired !== null ? (
          <PairedDone environmentId={paired.environmentId} by={paired.by} />
        ) : (
          <>
            <header className="flex flex-col gap-2 pb-6 text-center">
              <h2 className="break-words font-semibold text-[27px] leading-tight tracking-[-0.025em] max-sm:text-[23px]">{name === null ? "Connect a machine" : `Connecting to ${name}`}</h2>
              {served.state === "pairing" ? null : served.state === "failed" ? (
                <p className="text-destructive">The link from runnerbox didn't pair: {served.error} Type a fresh code from runnerbox pair below.</p>
              ) : connecting !== null ? (
                <p className="text-muted-foreground">{connecting.target.kind === "ssh" ? "Over SSH, with your own keys and ssh config." : "At its address, with the code it printed."}</p>
              ) : PAGE.setup === "note" ? (
                <p className="text-muted-foreground">
                  Runnerbox runs on your machine, and this page reaches it at an HTTPS address, such as from tailscale serve.
                  {HTTPS_DOCS ? (
                    <>
                      {" "}
                      <a className="text-foreground underline decoration-foreground/30 underline-offset-3" href={HTTPS_DOCS} target="_blank" rel="noreferrer">
                        How to give it one
                      </a>
                    </>
                  ) : null}
                </p>
              ) : (
                <p className="text-muted-foreground">{SUBTITLE}</p>
              )}
            </header>
            {/* An unreadable saved machines file looks like a first run: say so, with the way out. */}
            <CatalogProblem className="pb-4" />
            <ConnectField field={field} rules={PAGE.input} />
            {/* While asking for a code, showing the SSH options or offering Local Network settings, the field is the one job, unless a name wasn't found and the list holds what's there. */}
            {field.phase.kind === "typing" && (field.options === null || field.failure?.notFound?.pointing) && field.failure?.localNetwork === undefined && anything ? (
              <div className="pt-4">
                <FoundList found={found} field={field} connect={PAGE.connect === "sign-in"} />
              </div>
            ) : null}
            <footer className="mt-auto flex flex-col items-center gap-5 pt-8">
              {connecting !== null ? (
                connecting.cancellable ? (
                  <Button variant="link" size="sm" className="text-muted-foreground" onClick={field.cancel}>
                    Cancel
                  </Button>
                ) : null
              ) : ["waiting", "reopen"].includes(field.localNetwork.state.phase) ? (
                <Button variant="link" size="sm" className="text-muted-foreground" onClick={field.cancel}>
                  Cancel
                </Button>
              ) : PAGE.setup === "commands" ? (
                <>
                  <Button variant="link" size="sm" className="text-muted-foreground" aria-expanded={settingUp} onClick={() => setSettingUp(!settingUp)}>
                    Set up a new machine
                  </Button>
                  {settingUp ? <SetUpMachine /> : null}
                </>
              ) : null}
            </footer>
          </>
        )}
      </main>
    </div>
  );
}
