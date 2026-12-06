import type { PlatformChoice } from "../platform/choosePlatform.ts";

// What the first-run page offers on each platform. The hosted page can't help start runnerbox, so
// it skips to pairing at an HTTPS address. Connect shows only where the platform has it: with a
// sign-in where the platform can start one (the desktop app, at a relay the person names), and
// without one where it can't yet (the hosted page, until its sign-in shell ships).
export function firstRun({ kind, platform }: PlatformChoice) {
  return {
    setup: kind === "hosted" ? "note" : "commands",
    ssh: platform.ssh !== undefined,
    connect: platform.connect === undefined ? "none" : platform.connect.signIn === undefined ? "not-here" : "sign-in",
  } as const;
}
