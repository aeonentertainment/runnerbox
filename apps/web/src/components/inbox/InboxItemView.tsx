import { ChevronRight } from "lucide-react";
import { useEffect } from "react";
import { useActiveEnvironment } from "../../hooks/useEnvironment.ts";
import type { useInboxWrites } from "../../hooks/useInboxWrites.ts";
import type { ItemRow } from "../../lib/inboxRows.ts";
import { rowWhere } from "../../lib/inboxWords.ts";
import { EnvironmentScope } from "../../state/environmentScope.ts";
import { type InboxMachine, monitorsAtom } from "../../state/inbox.ts";
import { appAtomRegistry } from "../../rpc/atomRegistry.ts";
import { runtime } from "../../runtime.ts";
import { ItemEvidence } from "../ItemEvidence.tsx";
import { FailureValues } from "../job/FailureValues.tsx";
import { Reading } from "../Reading.tsx";
import { ThreadColumn } from "../ThreadColumn.tsx";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible.tsx";
import { ChangeBrokeIt } from "./ChangeBrokeIt.tsx";
import { FreeMemoryProof } from "./FreeMemoryProof.tsx";
import { ItemPulls } from "./ItemPulls.tsx";
import { InboxActions } from "./InboxActions.tsx";
import { RunHistory } from "./RunHistory.tsx";

// The item's thread lives on one machine: the switcher's, when it reports the item, so a thread
// already started there carries on; otherwise the machine that saw it last.
function threadMachine(row: ItemRow, activeId: string | undefined) {
  return row.copies.find((copy) => copy.environmentId === activeId)?.environmentId ?? row.newestOn;
}

// Each machine measures only its own memory, so the proof comes from a copy that holds samples,
// the newest one's first, read on the machine that sent it.
function memoryCopy(row: ItemRow) {
  const measured = row.copies.filter(({ item }) => item.kind === "failure" && item.verdict === "infra" && (item.evidence.machine?.samples ?? 0) > 0);
  return measured.find((copy) => copy.environmentId === row.newestOn) ?? measured[0];
}

// The opened item: its title and what it costs, what happened and why it's the owner's, the fix, then
// the proof, with the buttons held at the bottom. Its agent thread is in the chat dock, on the item's
// machine.
export function InboxItemView({ row, machines, writes, onAway }: { row: ItemRow; machines: ReadonlyArray<InboxMachine>; writes: ReturnType<typeof useInboxWrites>; onAway: () => void }) {
  // The machine the switcher shows, which is the first saved one until the owner picks.
  const environmentId = threadMachine(row, useActiveEnvironment().environment?.environmentId);
  const label = machines.find((machine) => machine.environmentId === environmentId)?.label ?? "";
  const { item } = row;
  // Opening an item a monitor looked into reads what it left, on each machine that looked, so its
  // "Answer ready" goes. Joined, so the effect runs when the set changes rather than every render.
  const unreadOn = row.copies
    .filter((copy) => machines.some((machine) => machine.environmentId === copy.environmentId && machine.monitors?.unread.includes(item.id)))
    .map((copy) => copy.environmentId)
    .join("\n");
  useEffect(() => {
    for (const machine of unreadOn.split("\n").filter(Boolean)) {
      runtime.run(machine, (client) => client["monitors.markRead"]({ itemId: item.id })).then(
        () => appAtomRegistry.refresh(monitorsAtom(machine)),
        () => undefined,
      );
    }
  }, [item.id, unreadOn]);
  const memory = memoryCopy(row);
  // A failure in a test is worth its values; one the machine caused isn't about them. The newest
  // failed attempt is the one the item's evidence is from.
  const failed = item.kind === "failure" && item.verdict !== "infra" ? item.evidence.attempts.findLast((attempt) => attempt.conclusion === "failure" || attempt.conclusion === "timed_out") : undefined;
  const where = rowWhere(row, label);
  return (
    <EnvironmentScope value={environmentId}>
      <ThreadColumn key={`${environmentId}:${item.id}`} subject={{ _tag: "inbox", itemId: item.id }} title="This item" placeholder="Ask about this">
        {(thread) => (
          <div className="flex min-h-full flex-col">
            <Reading.Root className="enter mx-0 max-w-4xl flex-1 gap-6 pt-5 lg:px-10">
              <Reading.Header>
                <Reading.Title className="font-semibold text-[26px] leading-tight tracking-[-0.012em] max-sm:text-[22px]">{item.title}</Reading.Title>
                <Reading.Meta className={item.cost?.level === "blocking" ? "text-destructive" : undefined}>{[item.cost?.text, where].filter(Boolean).join(" · ")}</Reading.Meta>
              </Reading.Header>
              {/* A review item is about pull requests, not one check's runs. */}
              {item.pulls === undefined ? <RunHistory item={item} /> : null}
              <p className="max-w-[68ch] text-[15px] leading-relaxed">
                {item.happened} {item.why}
              </p>
              {item.repo && failed && (item.verdict === "code" || item.verdict === "unconfirmed") ? (
                <ChangeBrokeIt item={item} repo={item.repo} jobId={failed.jobId} environmentId={environmentId} />
              ) : (
                <>
                  {item.repo && failed ? <FailureValues repo={item.repo} jobId={failed.jobId} /> : null}
                  <Reading.Section heading="The fix">{item.action}</Reading.Section>
                </>
              )}
              {item.repo && item.pulls && item.pulls.length > 0 ? <ItemPulls repo={item.repo} pulls={item.pulls} /> : null}
              {memory ? (
                <EnvironmentScope value={memory.environmentId}>
                  <FreeMemoryProof item={memory.item} />
                </EnvironmentScope>
              ) : null}
              <ItemEvidence item={item} />
              <Collapsible>
                <CollapsibleTrigger className="group flex items-center gap-1 rounded-md text-muted-foreground text-xs outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
                  <ChevronRight className="size-3 transition-transform group-data-[panel-open]:rotate-90" />
                  How it was decided
                </CollapsibleTrigger>
                <CollapsiblePanel>
                  <ul className="flex flex-col gap-1 pt-2 font-mono text-[11.5px] text-muted-foreground">
                    {item.evidence.reasons.map((reason) => (
                      <li key={reason}>{reason}</li>
                    ))}
                    <li>{[item.kind, item.verdict, label].filter(Boolean).join(" · ")}</li>
                  </ul>
                </CollapsiblePanel>
              </Collapsible>
            </Reading.Root>
            <div className="sticky bottom-0 bg-background px-6 py-3 lg:px-10">
              <InboxActions row={row} writes={writes} thread={thread} onAway={onAway} />
            </div>
          </div>
        )}
      </ThreadColumn>
    </EnvironmentScope>
  );
}
