import { AlarmClock, CircleCheck, CircleX, Loader, type LucideIcon, MessageSquareWarning, Sparkles, TriangleAlert, Undo2, Wrench } from "lucide-react";
import type { ItemRow, ItemStatus, ReviewRow } from "./inboxRows.ts";

export type RowStatus = { readonly label: string; readonly tone: string; readonly icon: LucideIcon };

// A row's status as a word, a mark and its colour. Red is only what's broken and amber only what
// needs a look; the rest stay white or dim.
const STATUS: Record<ItemStatus | ReviewRow["status"], RowStatus> = {
  fix_ready: { label: "Fix ready", tone: "text-warning", icon: Wrench },
  failing: { label: "Failing", tone: "text-destructive", icon: CircleX },
  back: { label: "Back", tone: "text-foreground", icon: Undo2 },
  answer_ready: { label: "Answer ready", tone: "text-foreground", icon: Sparkles },
  looking: { label: "Agent looking", tone: "text-muted-foreground", icon: Loader },
  snoozed: { label: "Snoozed", tone: "text-muted-foreground", icon: AlarmClock },
  settled: { label: "Settled", tone: "text-muted-foreground", icon: CircleCheck },
  handled: { label: "Handled", tone: "text-muted-foreground", icon: CircleCheck },
  review_done: { label: "Review done", tone: "text-warning", icon: MessageSquareWarning },
  reviewing: { label: "Review running", tone: "text-muted-foreground", icon: Loader },
};
const WORTH_A_LOOK: RowStatus = { label: "Worth a look", tone: "text-warning", icon: TriangleAlert };

export const reviewStatus = (row: ReviewRow) => STATUS[row.status];

// Something that blocks nothing isn't failing, whatever the rule that found it watches. An older
// server sends no cost, and its items stay failing.
export const itemStatusWords = ({ status, item }: ItemRow) => (status === "failing" && item.cost && item.cost.level !== "blocking" ? WORTH_A_LOOK : STATUS[status]);

export const lowerFirst = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

// Where a row's item is. A machine's own kind of item is keyed by its machine (mergeKey), and
// another machine may report one with the same id and words, so it names the machine; a shared one
// names its install or repository.
export const rowWhere = (row: ItemRow, machine: string) => (row.id !== row.item.id ? machine : (row.item.install ?? row.item.repo ?? machine));

// Under a row's title: where it is, then what it costs, "linux-box · blocking 2 pull requests".
export const itemMeta = (row: ItemRow, machine: string) => [rowWhere(row, machine), row.item.cost ? lowerFirst(row.item.cost.text) : null].filter(Boolean).join(" · ");

export const reviewMeta = ({ pull }: ReviewRow) => {
  const count = pull.review.p1 + pull.review.p2;
  return `${pull.repo} · ${count} ${count === 1 ? "thing" : "things"} to fix`;
};
