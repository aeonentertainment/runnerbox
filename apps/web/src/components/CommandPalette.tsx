import { inboxItems } from "@runnerbox/contracts";
import { useNavigate } from "@tanstack/react-router";
import { BookMarked, FlaskConical, ChartColumn, CircleDot, FileText, Gauge, GitPullRequest, LayoutDashboard, ListTree, Moon, Server } from "lucide-react";
import { useInbox } from "../hooks/useInbox.ts";
import { setTheme, THEMES } from "../hooks/useTheme.ts";
import { useRange } from "../hooks/useRange.ts";
import { useRepo } from "../hooks/useRepo.ts";
import { useRuns } from "../hooks/useRuns.ts";
import { useSettingsPlaces } from "../hooks/useSettingsPlaces.ts";
import { formatAge, jobName } from "../lib/format.ts";
import type { RootSearch } from "../lib/search.ts";
import { AutocompleteEmpty } from "./ui/autocomplete.tsx";
import { Command, CommandCollection, CommandDialog, CommandDialogPopup, CommandGroup, CommandGroupLabel, CommandInput, CommandItem, CommandList } from "./ui/command.tsx";

type Entry = { id: string; label: string; detail: string; icon: typeof LayoutDashboard; go: () => void };

// T3 Code's command palette: jump to a page, a setting, something that needs you or a recent run by typing part of it.
export function CommandPalette({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const navigate = useNavigate();
  const inbox = useInbox().data;
  const { days } = useRange();
  const { repo } = useRepo();
  const runs = useRuns(repo, days);
  const settings = useSettingsPlaces();
  const keep = (previous: RootSearch) => previous;
  const page = (id: string, label: string, to: "/" | "/overview" | "/runs" | "/flaky" | "/pulls" | "/insights" | "/memory" | "/speed" | "/runners", icon: typeof LayoutDashboard): Entry => ({ id, label, detail: "", icon, go: () => void navigate({ to, search: keep }) });
  const groups = [
    {
      value: "Pages",
      items: [page("needs-you", "Needs you", "/", CircleDot), page("overview", "Overview", "/overview", LayoutDashboard), page("runs", "Runs", "/runs", ListTree), page("flaky", "Flaky tests", "/flaky", FlaskConical), page("pulls", "Pull requests", "/pulls", GitPullRequest), page("insights", "Review results", "/insights", ChartColumn), page("memory", "Review rules", "/memory", BookMarked), page("speed", "Speed and cost", "/speed", Gauge), page("runners", "Runners", "/runners", Server)],
    },
    {
      value: "Settings",
      items: settings.flatMap((group) => group.sections).map((section): Entry => ({ id: section.to, label: section.label, detail: "Settings", icon: section.icon, go: () => void navigate({ to: section.to, search: keep }) })),
    },
    {
      value: "Theme",
      items: THEMES.map(([theme, label]): Entry => ({ id: `theme:${theme}`, label: `Theme: ${label}`, detail: "", icon: Moon, go: () => setTheme(theme) })),
    },
    {
      value: "Needs you",
      items: (inbox ? inboxItems(inbox) : []).map((item): Entry => ({
        id: item.id,
        label: item.title,
        detail: item.group === "needs_you" ? "needs you" : "nothing to do",
        icon: CircleDot,
        go: () => void navigate({ to: "/inbox/$itemId", params: { itemId: item.id }, search: keep }),
      })),
    },
    {
      value: "Recent runs",
      items: (runs.data ?? []).slice(0, 100).map((run): Entry => ({
        id: `run:${run.jobId}`,
        label: `${jobName(run)} #${run.runId}`,
        detail: `${run.branch ?? ""} ${formatAge(run.createdAt)} ago`.trim(),
        icon: FileText,
        go: () => void navigate({ to: "/runs/$jobId", params: { jobId: String(run.jobId) }, search: keep }),
      })),
    },
  ].filter((group) => group.items.length > 0);
  // What typing matches against, by entry.
  const searchText = new WeakMap<object, string>(groups.flatMap((group) => group.items.map((entry) => [entry, `${entry.label} ${entry.detail}`] as const)));

  return (
    <CommandDialog open={open} onOpenChange={onOpenChange}>
      <CommandDialogPopup aria-label="Jump to">
        <Command items={groups} itemToStringValue={(entry) => (typeof entry === "object" && entry !== null ? (searchText.get(entry) ?? "") : "")}>
          <CommandInput placeholder="Jump to a page, item or run" />
          <AutocompleteEmpty>Nothing matches.</AutocompleteEmpty>
          <CommandList>
            {(group: (typeof groups)[number]) => (
              <CommandGroup key={group.value} items={group.items}>
                <CommandGroupLabel>{group.value}</CommandGroupLabel>
                <CommandCollection>
                  {(entry: Entry) => (
                    <CommandItem
                      key={entry.id}
                      value={entry}
                      onClick={() => {
                        entry.go();
                        onOpenChange(false);
                      }}
                    >
                      <entry.icon />
                      <span className="min-w-0 flex-1 truncate">{entry.label}</span>
                      <span className="text-muted-foreground text-xs">{entry.detail}</span>
                    </CommandItem>
                  )}
                </CommandCollection>
              </CommandGroup>
            )}
          </CommandList>
        </Command>
      </CommandDialogPopup>
    </CommandDialog>
  );
}
