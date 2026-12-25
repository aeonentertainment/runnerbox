import { useEffect, useEffectEvent } from "react";

const TYPING = "input, textarea, select, [contenteditable='true']";
const COVERING = "[role='dialog'], [role='alertdialog'], [role='menu'], [role='listbox']";
export const CHAT_DOCK = "[data-chat-dock]";

// Single keys that act on what the page has open, such as J for the next row. They're the page's
// only while nobody is typing and nothing is open over it. With the chat open and nothing focused,
// a key is someone starting a question, so it acts on nothing.
export function useKeys(keys: Readonly<Record<string, (() => void) | null | undefined>>) {
  const press = useEffectEvent((event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.repeat || event.defaultPrevented) return;
    if (event.target instanceof Element && event.target.closest(TYPING)) return;
    const focused = document.activeElement !== null && document.activeElement !== document.body;
    if (!focused && document.querySelector(CHAT_DOCK)) return;
    const act = keys[event.key.toLowerCase()];
    if (!act || document.querySelector(COVERING)) return;
    event.preventDefault();
    act();
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => press(event);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
