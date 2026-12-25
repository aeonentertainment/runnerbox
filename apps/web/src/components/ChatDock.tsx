import { useAtomValue } from "@effect/atom-react";
import { useEffect, useRef } from "react";
import type { ThreadSubject } from "@runnerbox/contracts";
import { useActiveEnvironment } from "../hooks/useEnvironment.ts";
import { useRange } from "../hooks/useRange.ts";
import { useServerCapabilities } from "../hooks/useServerCapabilities.ts";
import { useThread } from "../hooks/useThread.ts";
import { appAtomRegistry } from "../rpc/atomRegistry.ts";
import { chatDockAskedAtom, chatDockNodeAtom, chatDockOpenAtom, pageThreadsAtom } from "../state/chatDock.ts";
import { EnvironmentScope } from "../state/environmentScope.ts";
import { ThreadPanel } from "./ThreadPanel.tsx";

const EDITOR = "[contenteditable='true']";
const TYPING = "input, textarea, select, [contenteditable='true']";

const CHAT: ThreadSubject = { _tag: "general" };

// The chat on no subject: the same thread on every page and for every window on the environment,
// or the one a page just `asked` in.
function Chat({ asked }: { asked: string | null }) {
  const { days } = useRange();
  const thread = useThread(CHAT, days, asked);
  return <ThreadPanel thread={thread} title="Chat" placeholder="Ask anything" empty="Ask about your runs, runners or reviews. It reads the same history these pages show." />;
}

// Whether the dock has anything to hold here: a page's own thread, or the chat on a server that has
// it, for a session that may use threads.
export function useChatDockAvailable() {
  const pageThreads = useAtomValue(pageThreadsAtom);
  const { threads, chat } = useServerCapabilities();
  return (pageThreads > 0 && threads) || chat;
}

// A chat docked beside whatever page is open, so a question never needs a trip to another page. A
// page about one thing, a run or an install's runners, draws that thread in here (ThreadColumn);
// every other page gets the chat on no subject. On a phone there's no room beside a page, so it
// rises over it as a sheet, and tapping the page above closes it.
export function ChatDock() {
  const open = useAtomValue(chatDockOpenAtom);
  const pageThreads = useAtomValue(pageThreadsAtom);
  const asked = useAtomValue(chatDockAskedAtom);
  const { environment } = useActiveEnvironment();
  const available = useChatDockAvailable();
  const shown = open && (available || asked !== null) && environment !== undefined;
  // A thread a page asked in is shown until the dock closes, then the dock is the switcher's again.
  useEffect(() => {
    if (!open) appAtomRegistry.set(chatDockAskedAtom, null);
  }, [open]);
  const aside = useRef<HTMLElement | null>(null);
  // Opening the chat is for asking, so its composer takes the keys once it's drawn, which may be
  // after the thread loads. Someone already typing elsewhere keeps their place.
  useEffect(() => {
    const node = aside.current;
    if (!shown || !node) return;
    const focus = () => {
      const editor = node.querySelector<HTMLElement>(EDITOR);
      if (!editor) return false;
      if (!document.activeElement?.closest(TYPING)) editor.focus();
      return true;
    };
    if (focus()) return;
    const watch = new MutationObserver(() => {
      if (focus()) watch.disconnect();
    });
    watch.observe(node, { childList: true, subtree: true });
    const stop = setTimeout(() => watch.disconnect(), 5_000);
    return () => {
      watch.disconnect();
      clearTimeout(stop);
    };
  }, [shown]);
  if (!shown) return null;
  return (
    <>
      <div aria-hidden className="fixed inset-0 z-40 bg-black/50 md:hidden" onClick={() => appAtomRegistry.set(chatDockOpenAtom, false)} />
      <aside
        aria-label="Chat"
        ref={(node) => {
          appAtomRegistry.set(chatDockNodeAtom, node);
          aside.current = node;
        }}
        data-chat-dock
        className="flex min-h-0 w-full shrink-0 flex-col border-l bg-background max-md:fixed max-md:inset-x-0 max-md:bottom-0 max-md:z-50 max-md:h-[85svh] max-md:rounded-t-2xl max-md:border-t max-md:border-l-0 md:w-[26rem]"
      >
        {pageThreads === 0 ? (
          <EnvironmentScope value={asked?.environmentId ?? environment.environmentId}>
            <Chat key={asked?.environmentId ?? environment.environmentId} asked={asked?.threadId ?? null} />
          </EnvironmentScope>
        ) : null}
      </aside>
    </>
  );
}
