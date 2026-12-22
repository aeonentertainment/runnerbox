import type { SshRoute } from "@runnerbox/client-runtime";
import type { PairedBy } from "../state/firstRunPaired.ts";

// What a first-run pairing goes to. `name` and `host` are what the screen calls it.
export type PairTarget =
  | { readonly kind: "ssh"; readonly route: SshRoute; readonly name: string; readonly code: string | null }
  | { readonly kind: "direct"; readonly address: string; readonly host: string; readonly code: string; readonly by: Exclude<PairedBy, "ssh"> };
