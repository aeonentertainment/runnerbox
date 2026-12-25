import { useState } from "react";
import { onlyUp } from "../lib/setUp.ts";

// `value` as onlyUp keeps it for `key`: null until first known, then only ever from false to true.
export function useOnlyUp(value: boolean | null, key: string): boolean | null {
  const [kept, setKept] = useState<{ readonly key: string; readonly value: boolean | null }>({ key, value: null });
  const next = onlyUp(kept.key === key ? kept.value : null, value);
  // Kept during render, as React allows for state derived from earlier renders, so it never draws twice.
  if (kept.key !== key || kept.value !== next) setKept({ key, value: next });
  return next;
}
