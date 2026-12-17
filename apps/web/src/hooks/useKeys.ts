import { useEffect, useEffectEvent } from "react";

const TYPING = "input, textarea, select, [contenteditable='true']";
const COVERING = "[role='dialog'], [role='alertdialog'], [role='menu'], [role='listbox']";

// Single keys that act on what the page has open, such as J for the next row. They're the page's
// only while nobody is typing and nothing is open over it.
export function useKeys(keys: Readonly<Record<string, (() => void) | null | undefined>>) {
  const press = useEffectEvent((event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.repeat || event.defaultPrevented) return;
    if (event.target instanceof Element && event.target.closest(TYPING)) return;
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
