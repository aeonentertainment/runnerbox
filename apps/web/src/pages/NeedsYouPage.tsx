import { Waiting } from "../components/Waiting.tsx";
import { useNavigate, useParams } from "@tanstack/react-router";
import { SinceLine } from "../components/inbox/SinceLine.tsx";
import { InboxItemView } from "../components/inbox/InboxItemView.tsx";
import { CustomSnoozeDialogHost } from "../components/inbox/CustomSnoozeDialog.tsx";
import { InboxList } from "../components/inbox/InboxList.tsx";
import { ReadyToMerge } from "../components/inbox/ReadyToMerge.tsx";
import { RecentAlerts } from "../components/inbox/RecentAlerts.tsx";
import { ListDetail } from "../components/ListDetail.tsx";
import { ListHeader } from "../components/ListHeader.tsx";
import { RangeMenu } from "../components/RangeMenu.tsx";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../components/ui/empty.tsx";
import { useActiveEnvironment } from "../hooks/useEnvironment.ts";
import { useInboxEverywhere } from "../hooks/useInboxEverywhere.ts";
import { useInboxWrites } from "../hooks/useInboxWrites.ts";
import { useRange } from "../hooks/useRange.ts";
import { useKeys } from "../hooks/useKeys.ts";
import { findRow, type ItemRow } from "../lib/inboxRows.ts";
import type { RootSearch } from "../lib/search.ts";

// The page the app opens on: everything that needs the owner, across every connected machine, with
// the picked one in full beside the list. With none picked it's the first, so the costliest thing
// is already explained. J and K move through the list.
export function NeedsYouPage() {
  const { itemId } = useParams({ strict: false });
  const navigate = useNavigate();
  const { machines, rows, loaded } = useInboxEverywhere();
  const { days } = useRange();
  const writes = useInboxWrites(machines);
  const activeId = useActiveEnvironment().environment?.environmentId;
  const shown = itemId === undefined ? rows.needsYou[0] : findRow(rows.all, itemId, activeId);
  const at = rows.needsYou.findIndex((row) => row.id === shown?.id);
  const go = (row: ItemRow) => void navigate({ to: "/inbox/$itemId", params: { itemId: row.id }, search: (previous: RootSearch) => previous, replace: true });
  const move = (by: number) => {
    const next = rows.needsYou[at + by];
    if (next) go(next);
  };
  // The one after a row just put away, or the list once it was the last.
  const next = rows.needsYou[at + 1] ?? rows.needsYou[at - 1];
  const onAway = () => (next ? go(next) : void navigate({ to: "/", search: (previous: RootSearch) => previous }));
  useKeys({ j: () => move(1), k: () => move(-1) });
  if (!loaded) return <Waiting />;
  // The inbox also reads launcher events and live runner state, so a machine with no job log can
  // still have something that needs the owner, such as a slot that keeps failing.
  const empty = rows.reviews.length === 0 && machines.every((machine) => !machine.inbox || (machine.inbox.summary.jobs === 0 && machine.inbox.items.length === 0 && machine.inbox.quiet.length === 0));
  const [title, description] = empty
    ? ["No job history yet", "Run runnerbox report --repo owner/name on a server's machine to sync one."]
    : itemId === undefined
      ? ["Nothing needs you", "Anything that breaks, slows down or waits too long shows up here."]
      : ["This one is gone", "It may have been fixed, or fallen outside the time range."];
  return (
    <>
      {/* Above the list and the item; on a phone an opened item has the screen to itself. */}
      <div className={itemId !== undefined ? "max-lg:hidden" : undefined}>
        <SinceLine days={days} />
      </div>
      <ListDetail
        name="home"
        home="/"
        open={itemId !== undefined || empty}
        list={
          <>
            <ListHeader title="Needs you" note={<RangeMenu />} />
            <RecentAlerts itemIds={new Set(rows.all.map((row) => row.item.id))} />
            <InboxList rows={rows} machines={machines} selectedId={shown?.id} />
            <ReadyToMerge />
          </>
        }
        detail={
          shown ? (
            <InboxItemView key={shown.id} row={shown} machines={machines} writes={writes} onAway={onAway} />
          ) : (
            <Empty>
              <EmptyHeader>
                <EmptyTitle>{title}</EmptyTitle>
                <EmptyDescription>{description}</EmptyDescription>
              </EmptyHeader>
            </Empty>
          )
        }
      />
      <CustomSnoozeDialogHost />
    </>
  );
}
