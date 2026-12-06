import type { PlatformChoice } from "../platform/choosePlatform.ts";

// What the first-run page offers on each platform. The hosted page can't help start runnerbox, so
// it skips to pairing at an HTTPS address. Connect shows only where the platform has it: the desktop
// app offers a sign-in, at the relay its build names or one the person names; the hosted page's
// relay decides, by whether its config gives the page a way to sign in with Clerk.
export function firstRun({ kind, platform }: PlatformChoice) {
  return {
    setup: kind === "hosted" ? "note" : "commands",
    ssh: platform.ssh !== undefined,
    connect: platform.connect === undefined ? "none" : kind === "hosted" ? "if-relay-allows" : "sign-in",
  } as const;
}
