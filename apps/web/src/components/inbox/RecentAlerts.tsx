import { type FiredAlert, lateFindingId } from "@runnerbox/contracts";
import { useAlerts } from "../../hooks/useAlerts.ts";
import { formatAge } from "../../lib/format.ts";
import { AlertLink } from "../AlertLink.tsx";

const DAY_MS = 24 * 60 * 60_000;

// What the owner's alert rules fired in the last day on the active machine, above what needs them.
// One about a pull request whose review after merging has its own item in `itemIds` is left to it.
export function RecentAlerts({ itemIds }: { itemIds: ReadonlySet<string> }) {
  const { view } = useAlerts();
  const shownBelow = (subject: FiredAlert["subject"]) => subject._tag === "pull" && itemIds.has(lateFindingId(subject.repo, subject.number));
  const recent = (view?.fired ?? []).filter((alert) => Date.now() - Date.parse(alert.at) < DAY_MS && !shownBelow(alert.subject)).slice(0, 5);
  if (recent.length === 0) return null;
  return (
    <div className="px-4.5 pb-3">
      <div className="pb-1 text-muted-foreground text-xs">Alerts</div>
      {recent.map((alert) => (
        <div key={alert.id} className="flex items-baseline gap-2 py-1">
          <AlertLink alert={alert} className="min-w-0 flex-1 truncate text-sm hover:underline" />
          <span className="shrink-0 text-muted-foreground text-xs">{formatAge(alert.at)}</span>
        </div>
      ))}
    </div>
  );
}
