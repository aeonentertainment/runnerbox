import { useLayoutEffect, useRef, useState } from "react";
import { observeResize } from "../lib/observeResize.ts";

// The height a diff needs so the notes held beside it end inside it. They're placed by CSS anchors,
// out of the flow, so a long last one would otherwise run past the page's end. `notes` names the
// ones drawn, so they're measured again when it changes.
export function useRoomForNotes(notes: string) {
  const box = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(0);
  // Measuring the laid-out notes is synchronizing with the DOM.
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const held = [...element.querySelectorAll<HTMLElement>(".margin-note")];
    const measure = () => setHeight(Math.max(0, ...held.map((note) => (getComputedStyle(note).position === "absolute" ? note.offsetTop + note.offsetHeight : 0))));
    // The diff is watched as well as its box: it draws after the notes do, and moves their lines
    // without always making the box any taller.
    return observeResize([element, ...element.children, ...held], measure);
  }, [notes]);
  return { box, height };
}
