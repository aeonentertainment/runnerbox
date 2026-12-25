import { inboxItems, RPC_METHODS } from "@runnerbox/contracts";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { sessionMay } from "../lib/sessionMay.ts";
import { sessionScopesOf } from "../lib/sessionScopes.ts";
import { useNavigate } from "@tanstack/react-router";
import { useAtomSet } from "@effect/atom-react";
import { CircleCheck, CircleDot, FileText, type LucideIcon, MessageSquareText, Moon, RotateCw, ScanSearch } from "lucide-react";
import { useActiveEnvironment } from "../hooks/useEnvironment.ts";
import { usePullRequestsEverywhere } from "../hooks/usePullRequestsEverywhere.ts";
import { useServerCapabilities } from "../hooks/useServerCapabilities.ts";
import { runsByJob } from "../lib/runsByJob.ts";
import { runtime } from "../runtime.ts";
import { chatDockOpenAtom } from "../state/chatDock.ts";
import { useChatDockAvailable } from "./ChatDock.tsx";
import { settleWithUndo } from "./inbox/settleWithUndo.ts";
import { toastManager } from "./ui/toast.tsx";
import { useInboxEverywhere } from "../hooks/useInboxEverywhere.ts";
import { useInboxWrites } from "../hooks/useInboxWrites.ts";
import { useInbox } from "../hooks/useInbox.ts";
import { setTheme, THEMES } from "../hooks/useTheme.ts";
import { usePlaceShown } from "../hooks/usePlaceShown.ts";
import { useRange } from "../hooks/useRange.ts";
import { useRepo } from "../hooks/useRepo.ts";
import { useRuns } from "../hooks/useRuns.ts";
import { useSettingsPlaces } from "../hooks/useSettingsPlaces.ts";
import { formatAge, jobName, runRef } from "../lib/format.ts";
import { INSIGHTS, PLACES } from "../lib/places.ts";
import type { RootSearch } from "../lib/search.ts";
import { AutocompleteEmpty } from "./ui/autocomplete.tsx";
import { Command, CommandCollection, CommandDialog, CommandDialogPopup, CommandGroup, CommandGroupLabel, CommandInput, CommandItem, CommandList } from "./ui/command.tsx";

type Entry = { id: string; label: string; detail: string; icon: LucideIcon; go: () => void };

// T3 Code's command palette: jump to a page, a setting, something that needs you or a job's runs by
// typing part of it, or do what a person would type: review a pull request, rerun a failed job,
// settle an item, ask the agent. Each action is offered only where this session may do it.
export function CommandPalette({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const navigate = useNavigate();
  const inbox = useInbox().data;
  const { days } = useRange();
  const { repo } = useRepo();
  const runs = useRuns(repo, days);
  const settings = useSettingsPlaces();
  const keep = (previous: RootSearch) => previous;
  const environmentId = useActiveEnvironment().environment?.environmentId ?? "";
  const { rerun } = useServerCapabilities();
  const reviews = usePullRequestsEverywhere();
  // The machines whose live session may start a review now: a view kept from before a reconnect
  // with fewer rights says nothing about that.
  const mayReview = useStore(
    runtime.store,
    useShallow((state) => reviews.machines.map((machine) => machine.environmentId).filter((id) => sessionMay(sessionScopesOf(state, id), RPC_METHODS.reviewsStart))),
  );
  const openChat = useAtomSet(chatDockOpenAtom);
  const chat = useChatDockAvailable();
  const shown = usePlaceShown();
  // Settle goes through the inbox's own rows and writes, so it reaches every machine reporting the
  // item, is offered only where each may triage, and takes the same Undo.
  const everywhere = useInboxEverywhere();
  const writes = useInboxWrites(everywhere.machines);
  // An action's outcome shows as a toast, since the palette closes as it starts.
  const failed = (cause: unknown) => toastManager.add({ type: "error", title: "That didn't work", description: cause instanceof Error ? cause.message : "" });
  const doing = (title: string, work: () => Promise<unknown>) => () => void work().then(() => toastManager.add({ title }), failed);
  const jobs = runsByJob(runs.data ?? []);

  const groups = [
    {
      value: "Pages",
      items: [...PLACES, ...INSIGHTS].filter(shown).map(({ to, label, icon }): Entry => ({ id: to, label, detail: "", icon, go: () => void navigate({ to, search: keep }) })),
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
      value: "Do",
      items: [
        ...(chat ? [{ id: "ask", label: "Ask the agent", detail: "", icon: MessageSquareText, go: () => openChat(true) }] : []),
        // A pull request already being reviewed has nothing to start.
        ...reviews.pulls.flatMap(({ pull, environmentId: on, view }): Entry[] =>
          view.canReview === true && mayReview.includes(on) && pull.review?.state !== "queued" && pull.review?.state !== "running" ? [{ id: `review:${on}:${pull.repo}#${pull.number}`, label: `Review #${pull.number} ${pull.title}`, detail: pull.repo, icon: ScanSearch, go: doing(`Reviewing #${pull.number}`, () => reviews.start(on, pull.repo, pull.number)) }] : [],
        ),
        ...(rerun
          ? jobs.flatMap(({ newest }): Entry[] =>
              newest.conclusion === "failure" || newest.conclusion === "timed_out"
                ? [{ id: `rerun:${newest.jobId}`, label: `Rerun ${jobName(newest)} ${runRef(newest)}`, detail: newest.branch ?? "", icon: RotateCw, go: doing("Rerun started", () => runtime.run(environmentId, (client) => client["history.rerunJob"]({ repo: newest.repo, jobId: newest.jobId }))) }]
                : [],
            )
          : []),
        ...everywhere.rows.needsYou.flatMap((row): Entry[] =>
          writes.canTriage(row) ? [{ id: `settle:${row.id}`, label: `Settle ${row.item.title}`, detail: "", icon: CircleCheck, go: () => void settleWithUndo(writes, row).catch(failed) }] : [],
        ),
      ],
    },
    {
      // One row per job, its newest run first, rather than one per run of it.
      value: "Runs",
      items: jobs.map(({ newest, count }): Entry => ({
        id: `job:${newest.repo}:${jobName(newest)}`,
        label: jobName(newest),
        detail: `${runRef(newest)}${newest.branch ? ` on ${newest.branch}` : ""}, ${formatAge(newest.createdAt)} ago${count > 1 ? `, ${count} runs` : ""}`,
        icon: FileText,
        go: () => void navigate({ to: "/runs/$jobId", params: { jobId: String(newest.jobId) }, search: keep }),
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
