import { useState } from "react";
import type { useInboxWrites } from "../../hooks/useInboxWrites.ts";
import type { useThread } from "../../hooks/useThread.ts";
import type { ItemRow } from "../../lib/inboxRows.ts";
import { snoozeWakeLabel } from "../../lib/snoozePresets.ts";
import { useKeys } from "../../hooks/useKeys.ts";
import { KeyHint } from "../KeyHint.tsx";
import { Button } from "../ui/button.tsx";
import { toastManager } from "../ui/toast.tsx";
import { SnoozeMenu } from "./SnoozeMenu.tsx";

const FIRST_QUESTION = "Is this right, and what should I do about it?";

// An opened item's buttons. Approve when a rule wrote the fix and this session may approve it,
// otherwise Find out why, which asks the agent in the item's thread. Then Snooze and Settle, or
// the way back out of either. The first is also F, and Settle E. `onAway` runs once the item is
// snoozed or settled, to open the next.
export function InboxActions({ row, writes, thread, onAway }: { row: ItemRow; writes: ReturnType<typeof useInboxWrites>; thread: ReturnType<typeof useThread>; onAway: () => void }) {
  const [pending, setPending] = useState(false);
  const act = async (write: () => Promise<unknown>) => {
    setPending(true);
    try {
      await write();
    } catch (error) {
      toastManager.add({ type: "error", title: "That didn't work", description: error instanceof Error ? error.message : "" });
    } finally {
      setPending(false);
    }
  };
  // Reviews paused on the Claude account have nothing to look into, and the agent may run on that account.
  const askable = row.item.fix === undefined && row.item.kind !== "reviews_paused" && thread.view.items.length === 0 && thread.permitted && thread.provider?.available === true;
  const ask = () => void thread.send(FIRST_QUESTION);
  const findOutWhy = askable ? (
    <Button size="sm" disabled={pending} onClick={ask}>
      Find out why <KeyHint>F</KeyHint>
    </Button>
  ) : null;
  const triage = writes.canTriage(row);
  const approvable = writes.canApprove(row);
  const open = row.status !== "handled" && row.status !== "settled" && row.status !== "snoozed";
  const approve = () => void act(() => writes.approve(row));
  // A settle is one key away, so it says what it did and can be taken back.
  const settled = () => {
    toastManager.add({
      title: "Settled",
      description: row.item.title,
      actionProps: { children: "Undo", onClick: () => void writes.unsettle(row).catch((error: unknown) => toastManager.add({ type: "error", title: "That didn't work", description: error instanceof Error ? error.message : "" })) },
    });
    onAway();
  };
  const settle = () => void act(() => writes.settle(row).then(settled));
  useKeys({ f: pending || row.status === "settled" || row.status === "snoozed" ? null : open && approvable ? approve : askable ? ask : null, e: !pending && open && triage ? settle : null });
  if (row.status === "handled") return <div className="flex">{findOutWhy}</div>;
  if (row.status === "settled") {
    return (
      <div className="flex">
        {triage ? (
          <Button size="sm" variant="ghost-muted" disabled={pending} onClick={() => void act(() => writes.unsettle(row))}>
            Unsettle
          </Button>
        ) : null}
      </div>
    );
  }
  if (row.status === "snoozed") {
    const until = row.item.state?.snoozedUntil;
    return (
      <div className="flex flex-wrap items-center gap-2">
        {triage ? (
          <Button size="sm" variant="ghost-muted" disabled={pending} onClick={() => void act(() => writes.wake(row))}>
            Wake now
          </Button>
        ) : null}
        {until ? <span className="text-muted-foreground text-xs">Back in {snoozeWakeLabel(until, { now: new Date().toISOString() })}, or sooner if it fails again</span> : null}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2">
        {approvable ? (
          <Button size="sm" disabled={pending} onClick={approve}>
            Approve <KeyHint>F</KeyHint>
          </Button>
        ) : (
          findOutWhy
        )}
        {triage ? (
          <>
            <SnoozeMenu onSnooze={(until) => void act(() => writes.snooze(row, until).then(onAway))} />
            <Button size="sm" variant="ghost-muted" disabled={pending} onClick={settle}>
              Settle <KeyHint>E</KeyHint>
            </Button>
          </>
        ) : null}
      </div>
      {approvable ? <p className="text-muted-foreground text-xs">Applies when no job is running. You can undo it in Settings, Changes.</p> : null}
    </div>
  );
}
