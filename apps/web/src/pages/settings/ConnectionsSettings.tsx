import { PlusIcon } from "lucide-react";
import { useState } from "react";
import { useStore } from "zustand";
import { CatalogProblem } from "../../components/CatalogProblem.tsx";
import { ConnectionState } from "../../components/ConnectionState.tsx";
import { ConnectSection } from "../../components/ConnectSection.tsx";
import { PairForm } from "../../components/PairForm.tsx";
import { SettingsIntro } from "../../components/settings/SettingsIntro.tsx";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "../../components/settings/settingsLayout.tsx";
import { Button } from "../../components/ui/button.tsx";
import { Dialog, DialogDescription, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../../components/ui/dialog.tsx";
import { orderedRoutes } from "@runnerbox/client-runtime";
import { useActiveEnvironment } from "../../hooks/useEnvironment.ts";
import { useOwnerName } from "../../hooks/useOwnerName.ts";
import { pairingLinkDialogClosed, pairingLinkOpensDialog } from "../../pairingLink.ts";
import { routeAddress, routePhrase } from "../../lib/routes.ts";
import { runtime } from "../../runtime.ts";
import { usePreferences } from "../../state/preferences.ts";

// After T3 Code's connections panel: the environments this app has paired with, how it reaches each,
// and adding or forgetting one.
export function ConnectionsSettings() {
  const environments = useStore(runtime.store, (state) => state.environments);
  const connections = useStore(runtime.store, (state) => state.connections);
  const { environment } = useActiveEnvironment();
  const setActive = usePreferences((state) => state.setActive);
  // Open from the start when the app was loaded from a pairing link, until it's first closed.
  const [adding, setAdding] = useState(pairingLinkOpensDialog);
  const showAdding = (open: boolean) => {
    if (!open) pairingLinkDialogClosed();
    setAdding(open);
  };
  const { ownerName } = useOwnerName();
  // A forget the catalog refused, by environment, so the row says why it's still here.
  const [forgetFailed, setForgetFailed] = useState<{ readonly environmentId: string; readonly message: string } | null>(null);
  const forget = (environmentId: string) => {
    setForgetFailed(null);
    runtime.remove(environmentId).catch((error: unknown) => setForgetFailed({ environmentId, message: error instanceof Error ? error.message : String(error) }));
  };
  return (
    <SettingsPageContainer>
      <SettingsIntro>The runnerbox servers this app has paired with. Each is one machine and its history.</SettingsIntro>
      <CatalogProblem className="px-3 sm:px-4" />
      <SettingsSection
        title="Environments"
        headerAction={
          <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
            <PlusIcon className="size-3.5" /> Add environment
          </Button>
        }
      >
        {environments.map((saved) => (
          <SettingsRow
            key={saved.environmentId}
            title={
              <>
                {saved.label}
                {saved.environmentId === environment?.environmentId ? <span className="font-normal text-muted-foreground"> shown now</span> : null}
              </>
            }
            description={
              <>
                {orderedRoutes(saved.routes)
                  .map((route) => `${routePhrase(route)}${route.kind === "connect" ? ` (${ownerName(route.owner)})` : ""}, ${routeAddress(route)}`)
                  .join("; ")}
                {forgetFailed?.environmentId === saved.environmentId ? <span className="block text-destructive">Not forgotten: {forgetFailed.message}</span> : null}
              </>
            }
            control={
              <>
                <ConnectionState connection={connections[saved.environmentId]} className="text-xs" />
                {saved.environmentId === environment?.environmentId ? null : (
                  <Button variant="ghost-muted" size="xs" onClick={() => setActive(saved.environmentId)}>
                    Show
                  </Button>
                )}
                <Button variant="ghost-destructive" size="xs" onClick={() => forget(saved.environmentId)}>
                  Forget
                </Button>
              </>
            }
          />
        ))}
      </SettingsSection>
      <div className="px-3 sm:px-4">
        <ConnectSection />
      </div>
      <Dialog open={adding} onOpenChange={showAdding}>
        <DialogPopup className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Add environment</DialogTitle>
            <DialogDescription>
              Run <code className="font-mono text-foreground">runnerbox pair</code> on that machine for a code{runtime.canUseSsh ? ", or pair over SSH and leave the code empty" : ""}.
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <PairForm
              onPaired={(id) => {
                setActive(id);
                setAdding(false);
              }}
            />
          </DialogPanel>
        </DialogPopup>
      </Dialog>
    </SettingsPageContainer>
  );
}
