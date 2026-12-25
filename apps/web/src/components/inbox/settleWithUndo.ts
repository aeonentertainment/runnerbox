import type { Settled, useInboxWrites } from "../../hooks/useInboxWrites.ts";
import type { ItemRow } from "../../lib/inboxRows.ts";
import { toastManager } from "../ui/toast.tsx";

const failed = (cause: unknown) => toastManager.add({ type: "error", title: "That didn't work", description: cause instanceof Error ? cause.message : "" });

// Settles a row and says so with an Undo that takes back only what this settle did. Where some
// machines refused, it says how many held and offers Undo for those. Throws when none held, for
// the caller to show. The inbox's buttons, its E key and the command palette all settle through it.
export async function settleWithUndo(writes: ReturnType<typeof useInboxWrites>, row: ItemRow) {
  const settled: Settled = await writes.settle(row);
  if (settled.done.length === 0) throw settled.refused;
  const machines = new Set(row.copies.map((copy) => copy.environmentId)).size;
  const partly = settled.done.length < machines;
  toastManager.add({
    title: partly ? `Settled on ${settled.done.length} of ${machines} machines` : "Settled",
    description: partly && settled.refused instanceof Error ? settled.refused.message : row.item.title,
    actionProps: { children: "Undo", onClick: () => void writes.undoSettle(row, settled).catch(failed) },
  });
}
