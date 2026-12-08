import { appAtomRegistry } from "../rpc/atomRegistry.ts";
import { connectStatusAtom } from "../state/connect.ts";
import { Button } from "./ui/button.tsx";

// Runnerbox Connect's sign-in couldn't be checked, as when Clerk fails to give the hosted page a
// token: why, and another try, in place of a row that would otherwise show nothing.
export function ConnectStatusFailed({ error }: { error: unknown }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3">
      <p className="text-destructive">Couldn't check the sign-in. {error instanceof Error ? error.message : ""}</p>
      <Button variant="outline" size="sm" onClick={() => appAtomRegistry.refresh(connectStatusAtom)}>
        Try again
      </Button>
    </div>
  );
}
