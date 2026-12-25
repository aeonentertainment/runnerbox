import type { RunnerboxClient } from "@runnerbox/client-runtime";
import { RPC_METHODS } from "@runnerbox/contracts";
import type * as Effect from "effect/Effect";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import type { ItemRow } from "../lib/inboxRows.ts";
import { sessionMay } from "../lib/sessionMay.ts";
import { sessionScopesOf } from "../lib/sessionScopes.ts";
import { appAtomRegistry } from "../rpc/atomRegistry.ts";
import { runtime } from "../runtime.ts";
import { type InboxMachine, inboxWrittenAtom, proposalsAtom } from "../state/inbox.ts";

type Write = { readonly environmentId: string; readonly call: (client: RunnerboxClient) => Effect.Effect<unknown, unknown> };
// Where a settle held and when, which its Undo names. An older server says no time.
export type Settled = { readonly done: ReadonlyArray<{ readonly environmentId: string; readonly settledAt: string | undefined }>; readonly refused: unknown };

// Snooze, settle and approve for an inbox row, sent to every machine that reports the item, so it
// holds on each. Every machine is tried; the first refusal is thrown after, for the caller to show.
export function useInboxWrites(machines: ReadonlyArray<InboxMachine>) {
  // Every write changes its machine's items, which are asked again once every machine has answered,
  // and an approval its proposals too.
  const send = async (writes: ReadonlyArray<Write>, { proposals = false } = {}) => {
    const results = await Promise.allSettled(writes.map(({ environmentId, call }) => runtime.run(environmentId, call)));
    for (const { environmentId } of writes) {
      appAtomRegistry.update(inboxWrittenAtom(environmentId), (count) => count + 1);
      if (proposals) appAtomRegistry.refresh(proposalsAtom(environmentId));
    }
    const refused = results.find((result) => result.status === "rejected");
    if (refused) throw refused.reason;
  };
  const machinesOf = (row: ItemRow) => [...new Set(row.copies.map((copy) => copy.environmentId))];
  // Settles on each machine, answering with where it held, so its Undo reaches only those.
  const settle = async (row: ItemRow): Promise<Settled> => {
    const targets = machinesOf(row);
    const results = await Promise.allSettled(targets.map((environmentId) => runtime.run(environmentId, (client) => client["inbox.settle"]({ id: row.item.id }))));
    for (const environmentId of targets) appAtomRegistry.update(inboxWrittenAtom(environmentId), (count) => count + 1);
    const done = results.flatMap((result, index) => (result.status === "fulfilled" ? [{ environmentId: targets[index]!, settledAt: result.value?.settledAt }] : []));
    return { done, refused: results.find((result) => result.status === "rejected")?.reason ?? null };
  };
  const toEach = (row: ItemRow, call: Write["call"]) => [...new Set(row.copies.map((copy) => copy.environmentId))].map((environmentId) => ({ environmentId, call }));
  // The machines whose session may triage, so the row re-renders only when that changes.
  const triageable = useStore(
    runtime.store,
    useShallow((state) => machines.map((machine) => machine.environmentId).filter((environmentId) => sessionMay(sessionScopesOf(state, environmentId), RPC_METHODS.inboxSettle))),
  );
  // Each machine's rule wrote its own proposal for the item, so each copy approves its own.
  const fixesOf = (row: ItemRow) =>
    row.copies.flatMap(({ environmentId, item }) => {
      const answer = machines.find((machine) => machine.environmentId === environmentId)?.proposals;
      const proposal = answer?.proposals.find((each) => each.id === item.fix?.proposalId && each.status === "open");
      return proposal && answer?.canApprove ? [{ environmentId, proposal }] : [];
    });
  return {
    snooze: (row: ItemRow, until: string) => send(toEach(row, (client) => client["inbox.snooze"]({ id: row.item.id, until }))),
    wake: (row: ItemRow) => send(toEach(row, (client) => client["inbox.wake"]({ id: row.item.id }))),
    settle,
    // Takes back only the settles `settled` names; a machine where something newer was decided since keeps it.
    undoSettle: (row: ItemRow, settled: Settled) =>
      send(settled.done.map(({ environmentId, settledAt }) => ({ environmentId, call: (client: RunnerboxClient) => client["inbox.unsettle"]({ id: row.item.id, ...(settledAt === undefined ? {} : { settledAt }) }) }))),
    unsettle: (row: ItemRow) => send(toEach(row, (client) => client["inbox.unsettle"]({ id: row.item.id }))),
    canApprove: (row: ItemRow) => fixesOf(row).length > 0,
    // Snooze, settle and their undoing, offered only where every machine's session may do them.
    canTriage: (row: ItemRow) => row.copies.every(({ environmentId }) => triageable.includes(environmentId)),
    // Applied when no job is running, as the rule's own sentence says.
    approve: (row: ItemRow) =>
      send(
        fixesOf(row).map(({ environmentId, proposal }) => ({ environmentId, call: (client: RunnerboxClient) => client["proposals.approve"]({ id: proposal.id, hash: proposal.hash, when: "idle" }) })),
        { proposals: true },
      ),
  };
}
