import { orderedRoutes, type SavedEnvironment } from "@runnerbox/client-runtime";
import { routeAddress, routePhrase } from "../lib/routes.ts";

// A machine the relay lists whose ID an environment saved here also claims, with another key. The
// client can't tell which is honest, so this names both sides as plain text, each on its own line
// so neither label can run into the other, and favours neither.
export function PinConflictNotice({ saved, linkLabel, linkedBy }: { saved: SavedEnvironment; linkLabel: string; linkedBy: string }) {
  const route = orderedRoutes(saved.routes)[0];
  return (
    <div className="flex max-w-xl flex-col gap-0.5 text-destructive">
      <span>Two machines claim this ID and hold different keys, so one of them isn't that machine:</span>
      <span className="break-all">
        <span className="font-mono text-foreground">{saved.label}</span>, saved here{route === undefined ? "" : `, ${routePhrase(route)} at ${routeAddress(route)}`}
      </span>
      <span className="break-all">
        <span className="font-mono text-foreground">{linkLabel}</span>, {linkedBy}
      </span>
      <span>
        If you don't recognise the saved one, forget it, then add this link. If you don't recognise the link, leave it unadded. If you recognise neither, do both and ask whoever
        runs the machine.
      </span>
    </div>
  );
}
