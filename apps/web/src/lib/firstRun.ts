import type { PlatformChoice } from "../platform/choosePlatform.ts";

// What the first-run page offers on each platform. The hosted page can't help start runnerbox, so
// it skips to pairing at an HTTPS address. Connect shows only where the platform has it, as a
// sign-in: the desktop app's, at the relay its build names or one the person names, and the hosted
// page's, with Clerk at the relay its deploy names.
export function firstRun({ kind, platform }: PlatformChoice) {
  return {
    setup: kind === "hosted" ? "note" : "commands",
    ssh: platform.ssh !== undefined,
    connect: platform.connect === undefined ? "none" : "sign-in",
  } as const;
}
