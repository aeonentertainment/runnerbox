import type { RunnerTile } from "@runnerbox/contracts";
import type { BaySize } from "./baySize.ts";

export type BayState = RunnerTile["state"] | "last_seen";

// Each state's word on a bay's first line, so no state reads by colour alone. `narrow` fits a 64px
// column at the compact size's 12px; `wide` fits 96px at 13px, the regular size wider than a phone.
const WORDS: Record<BayState, { readonly wide: string; readonly narrow: string }> = {
  running: { wide: "running", narrow: "running" },
  maybe_running: { wide: "ready or busy", narrow: "busy?" },
  ready: { wide: "ready", narrow: "ready" },
  stepped_aside: { wide: "stepped aside", narrow: "aside" },
  starting: { wide: "starting", narrow: "starting" },
  retrying: { wide: "failing to start", narrow: "failing" },
  stopped: { wide: "stopped", narrow: "stopped" },
  last_seen: { wide: "last seen", narrow: "last seen" },
};

// The word a bay shows at a page's bay size, on a phone and wider. A phone's four columns are
// under 90px at either size, so it always gets the narrow word.
export const bayWords = (state: BayState, size: BaySize) => {
  const words = WORDS[state];
  return { phone: words.narrow, wider: size === "compact" ? words.narrow : words.wide };
};
