import type { SessionSummary } from "@runnerbox/contracts";
import { useState } from "react";
import { runtime } from "../../runtime.ts";
import { AlertDialog, AlertDialogClose, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogPopup, AlertDialogTitle } from "../ui/alert-dialog.tsx";
import { Button } from "../ui/button.tsx";
import { toastManager } from "../ui/toast.tsx";

// Ends a device's or agent's access, once the owner says so again: it can only come back with a new code.
export function RevokeSession({ environmentId, session, onRevoked }: { environmentId: string; session: SessionSummary; onRevoked: () => void }) {
  const [open, setOpen] = useState(false);
  const revoke = () => {
    setOpen(false);
    runtime.run(environmentId, (client) => client["access.revokeSession"]({ id: session.id })).then(
      () => {
        toastManager.add({ title: `${session.label} can't reach it any more` });
        onRevoked();
      },
      (cause: unknown) => toastManager.add({ type: "error", title: "That didn't work", description: cause instanceof Error ? cause.message : "" }),
    );
  };
  return (
    <>
      <Button variant="ghost-destructive" size="xs" onClick={() => setOpen(true)}>
        Revoke
      </Button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>Revoke {session.label}?</AlertDialogTitle>
            <AlertDialogDescription>It stops working at once. To use it again, pair it with a new code.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter variant="bare">
            <AlertDialogClose render={<Button variant="ghost-muted" />}>Cancel</AlertDialogClose>
            <Button variant="destructive" onClick={revoke}>
              Revoke
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}
