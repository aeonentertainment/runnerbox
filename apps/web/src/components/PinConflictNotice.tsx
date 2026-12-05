import { orderedRoutes, type SavedEnvironment } from "@runnerbox/client-runtime";
import { routeAddress, routePhrase } from "../lib/routes.ts";

// A machine the relay lists whose ID an environment saved here also claims, with another key. The
// client can't tell which is honest, so this names both sides as plain text and favours neither.
export function PinConflictNotice({ saved, linkLabel, linkedBy }: { saved: SavedEnvironment; linkLabel: string; linkedBy: string }) {
  const route = orderedRoutes(saved.routes)[0];
  const where = route === undefined ? "" : `, ${routePhrase(route)} at ${routeAddress(route)}`;
  return (
    <span className="break-words text-destructive">
      Two machines claim this ID and prove different keys: {saved.label}{where}, saved here, and {linkLabel}, {linkedBy}. One of them isn't that machine. If you don't
      recognise the saved one, forget it, then add this link. If you don't recognise the link, leave it unadded. If you recognise neither, do both and ask whoever runs the
      machine.
    </span>
  );
}
