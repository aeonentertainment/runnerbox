import type { QueuedMessage, ThreadEvent, ThreadItem, ThreadSummary } from "@runnerbox/contracts";

// What the dock shows of one thread, folded from its stream: the logged items, the text the
// running turn has streamed so far, whether a turn is running, and the question waiting for it.
export type ThreadView = {
  readonly thread: ThreadSummary | null;
  readonly items: ReadonlyArray<ThreadItem>;
  readonly partial: { readonly turnId: string; readonly text: string } | null;
  readonly running: boolean;
  readonly queued: QueuedMessage | null;
};

export const EMPTY_VIEW: ThreadView = { thread: null, items: [], partial: null, running: false, queued: null };

export function foldThread(view: ThreadView, event: ThreadEvent): ThreadView {
  switch (event._tag) {
    case "Snapshot":
      return { thread: event.detail.thread, items: event.detail.items, partial: event.partial, running: event.detail.thread.running, queued: event.queued ?? null };
    case "AgentTextDelta":
      return {
        ...view,
        running: true,
        partial: view.partial?.turnId === event.turnId ? { turnId: event.turnId, text: view.partial.text + event.text } : { turnId: event.turnId, text: event.text },
      };
    case "UserMessage":
      return { ...view, items: [...view.items, event], running: true };
    case "AgentText":
      return { ...view, items: [...view.items, event], partial: null };
    // Blank text a model sent before calling a tool isn't an answer being written.
    case "ToolCall":
      return { ...view, items: [...view.items, event], partial: view.partial !== null && view.partial.text.trim() === "" ? null : view.partial };
    case "ReproduceStarted":
    case "ReproduceCommand":
    case "ReproduceEnded":
    case "ChangeProposed":
      return { ...view, items: [...view.items, event] };
    case "TurnEnded":
      return { ...view, items: [...view.items, event], partial: null, running: false };
    case "ThreadDeleted":
      return EMPTY_VIEW;
    case "Queued":
      return { ...view, queued: event.message };
    case "QueueCleared":
      return { ...view, queued: null };
  }
}

// Whether the thread's reproduce is running: it started, and hasn't ended since.
export const isReproducing = (items: ReadonlyArray<ThreadItem>) =>
  items.findLast((item) => item._tag === "ReproduceStarted" || item._tag === "ReproduceEnded")?._tag === "ReproduceStarted";
