import { useEffect, useEffectEvent } from "react";

const TYPING = "input, textarea, select, [contenteditable='true']";
const COVERING = "[role='dialog'], [role='alertdialog'], [role='menu'], [role='listbox']";
export const CHAT_DOCK = "[data-chat-dock]";

// Single keys that act on what the page has open, such as J for the next row. They're the page's
// only while nobody is typing and nothing is open over it. With the chat open and nothing focused,
// or with focus anywhere in the chat, a key is someone asking, so it acts on nothing. Letters go by
// the key's place, so J is J on a keyboard that types another alphabet.
export function useKeys(keys: Readonly<Record<string, (() => void) | null | undefined>>) {
  const press = useEffectEvent((event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.repeat || event.isComposing || event.defaultPrevented) return;
    if (event.target instanceof Element && event.target.closest(TYPING)) return;
    const focus = document.activeElement;
    const inChat = focus === null || focus === document.body ? document.querySelector(CHAT_DOCK) !== null : focus.closest(CHAT_DOCK) !== null;
    if (inChat) return;
    const act = keys[/^Key[A-Z]$/.test(event.code) ? event.code.slice(3).toLowerCase() : event.key.toLowerCase()];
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
