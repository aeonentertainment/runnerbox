import { useAlerts } from "../../hooks/useAlerts.ts";
import { formatAge } from "../../lib/format.ts";
import { AlertLink } from "../AlertLink.tsx";

const DAY_MS = 24 * 60 * 60_000;

// What the owner's alert rules fired in the last day on the active machine, above what needs them.
export function RecentAlerts() {
  const { view } = useAlerts();
  const recent = (view?.fired ?? []).filter((alert) => Date.now() - Date.parse(alert.at) < DAY_MS).slice(0, 5);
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
