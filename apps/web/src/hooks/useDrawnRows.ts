import { useEffect, useRef, useState } from "react";

// How many rows a long table draws at first, and adds each time its end nears the screen.
export const DRAWN_ROWS = 200;

// A long table's rows, drawn in steps: the first DRAWN_ROWS, then more as the marker after the
// table comes within a screen of view, or all at once with `showAll`. `reset` names what the rows
// are, such as their filter, so a new set starts again from the top.
export function useDrawnRows<T>(rows: ReadonlyArray<T>, reset: string) {
  const [limit, setLimit] = useState(DRAWN_ROWS);
  const [shownFor, setShownFor] = useState(reset);
  if (shownFor !== reset) {
    setShownFor(reset);
    setLimit(DRAWN_ROWS);
  }
  const marker = useRef<HTMLDivElement>(null);
  const more = rows.length > limit;
  useEffect(() => {
    const node = marker.current;
    if (!more || !node) return;
    const watch = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setLimit((current) => current + DRAWN_ROWS);
    }, { rootMargin: "100% 0px" });
    watch.observe(node);
    return () => watch.disconnect();
  }, [more, limit]);
  return { drawn: more ? rows.slice(0, limit) : rows, hidden: Math.max(0, rows.length - limit), marker, showAll: () => setLimit(Number.POSITIVE_INFINITY) };
}
