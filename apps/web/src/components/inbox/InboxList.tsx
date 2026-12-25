import { Link } from "@tanstack/react-router";
import { AnimatePresence } from "motion/react";
import { useHistoryReading } from "../../hooks/useHistoryReading.ts";
import { useNow } from "../../hooks/useNow.ts";
import { formatAge } from "../../lib/format.ts";
import type { InboxMachine } from "../../state/inbox.ts";
import type { InboxRows, ItemRow, ReviewRow } from "../../lib/inboxRows.ts";
import { itemMeta, itemStatusWords, lowerFirst, reviewMeta, reviewStatus } from "../../lib/inboxWords.ts";
import type { RootSearch } from "../../lib/search.ts";
import { snoozeWakeLabel } from "../../lib/snoozePresets.ts";
import { InboxDraftLine } from "./InboxDraftLine.tsx";
import { InboxRow } from "./InboxRow.tsx";
import { InboxShelf } from "./InboxShelf.tsx";

const keep = (previous: RootSearch) => previous;

// The Needs you list: what needs the owner, most costly first, then their reviews that found
// something, then the working, snoozed and settled shelves, and what was handled without them.
export function InboxList({ rows, machines, selectedId }: { rows: InboxRows; machines: ReadonlyArray<InboxMachine>; selectedId: string | undefined }) {
  // Nothing found while the first read is still going isn't an all-clear.
  const { unfinished } = useHistoryReading(undefined);
  const now = useNow(60_000);
  const labelOf = (environmentId: string) => machines.find((machine) => machine.environmentId === environmentId)?.label ?? "";
  const item = (row: ItemRow, status = itemStatusWords(row)) => (
    <InboxRow
      key={row.id}
      status={status}
      title={row.item.title}
      meta={itemMeta(row, labelOf(row.newestOn))}
      age={formatAge(row.item.at)}
      active={row.id === selectedId}
      dim={row.status === "looking"}
      render={<Link to="/inbox/$itemId" params={{ itemId: row.id }} search={keep} />}
    >
      <InboxDraftLine itemId={row.item.id} environmentIds={row.copies.map((copy) => copy.environmentId)} />
    </InboxRow>
  );
  const review = (row: ReviewRow) => {
    const [owner = "", name = ""] = row.pull.repo.split("/");
    return (
      <InboxRow
        key={row.id}
        status={reviewStatus(row)}
        title={`#${row.pull.number} ${row.pull.title}`}
        meta={reviewMeta(row)}
        age={formatAge(row.pull.review.startedAt)}
        active={false}
        dim={row.status === "reviewing"}
        render={<Link to="/pulls/$owner/$name/$number" params={{ owner, name, number: String(row.pull.number) }} search={keep} />}
      />
    );
  };
  const snoozed = (row: ItemRow) => {
    const until = row.item.state?.snoozedUntil;
    const words = itemStatusWords(row);
    return item(row, until ? { ...words, label: `Snoozed · ${snoozeWakeLabel(until, { now: new Date(now).toISOString() })}` } : words);
  };
  const waiting = rows.needsYou.length + rows.reviews.length;
  return (
    <nav aria-label="Needs you" className="flex flex-col gap-3 px-2 pb-4">
      {waiting > 0 ? (
        <ul className="flex flex-col gap-0.5">
          <AnimatePresence initial={false}>
            {rows.needsYou.map((row) => item(row))}
            {rows.reviews.map(review)}
          </AnimatePresence>
        </ul>
      ) : (
        <p className="px-2.5 py-2 text-muted-foreground">{unfinished ?? "Nothing is wrong."}</p>
      )}
      <div className="flex flex-col">
        <InboxShelf label="Working" count={rows.working.items.length + rows.working.reviews.length}>
          {rows.working.items.map((row) => item(row))}
          {rows.working.reviews.map(review)}
        </InboxShelf>
        <InboxShelf label="Snoozed" count={rows.snoozed.length}>
          {rows.snoozed.map(snoozed)}
        </InboxShelf>
        <InboxShelf label="Settled" count={rows.settled.length}>
          {rows.settled.map((row) => item(row))}
        </InboxShelf>
      </div>
      {rows.handled.length > 0 ? (
        <p className="px-2.5 text-muted-foreground text-xs">
          Handled without you:{" "}
          {rows.handled.map(({ title, itemId }, index) => (
            <span key={title}>
              {index > 0 ? ", " : null}
              {itemId === null ? (
                lowerFirst(title)
              ) : (
                <Link to="/inbox/$itemId" params={{ itemId }} search={keep} className="underline-offset-4 hover:text-foreground hover:underline">
                  {lowerFirst(title)}
                </Link>
              )}
            </span>
          ))}
          .
        </p>
      ) : null}
    </nav>
  );
}
