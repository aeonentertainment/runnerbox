import { useState } from "react";
import { useMediaQuery } from "./useMediaQuery.ts";

// A chart's shape draws itself in once, when it first shows. After that new readings just appear,
// so a chart that's always getting them never keeps moving. Spread onto a Recharts shape.
export function useDrawOnce() {
  const still = useMediaQuery("(prefers-reduced-motion: reduce)");
  const [drawn, setDrawn] = useState(false);
  return { isAnimationActive: !drawn && !still, animationDuration: 500, animationEasing: "ease-out", onAnimationEnd: () => setDrawn(true) } as const;
}
