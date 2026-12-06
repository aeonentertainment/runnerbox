import type { PlatformChoice } from "../platform/choosePlatform.ts";

// What the first-run page offers on each platform. The hosted page can't help start runnerbox, so
// it skips to pairing at an HTTPS address. Connect shows only where the platform has it: with a
// sign-in where the platform can start one (the desktop app, at the relay its build names or one
// the person names), and
// otherwise (the hosted page, until its sign-in shell ships) only once there's a session.
export function firstRun({ kind, platform }: PlatformChoice) {
  return {
    setup: kind === "hosted" ? "note" : "commands",
    ssh: platform.ssh !== undefined,
    connect: platform.connect === undefined ? "none" : platform.connect.signIn === undefined ? "once-signed-in" : "sign-in",
  } as const;
}
