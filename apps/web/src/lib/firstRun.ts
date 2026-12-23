import type { PlatformChoice } from "../platform/choosePlatform.ts";

// What the first-run page offers on each platform. The hosted page can't help start runnerbox, so
// it skips to pairing at an HTTPS address, and has no server on this machine to look for or pair a
// code alone with. SSH hosts, the names in the ssh config and machines on the network are the desktop app's. Connect shows
// only where the platform has it: the desktop app offers a sign-in, at the relay its build names or
// one the person names; the hosted page's relay decides, by whether its config gives the page a way
// to sign in with Clerk.
export function firstRun({ kind, platform }: PlatformChoice) {
  const hosted = kind === "hosted";
  return {
    setup: hosted ? "note" : "commands",
    input: { ssh: platform.ssh !== undefined, thisMachine: !hosted, hosted },
    sshConfig: platform.ssh?.configHosts !== undefined,
    network: platform.ssh?.browseNetwork !== undefined,
    connect: platform.connect === undefined ? "none" : hosted ? "if-relay-allows" : "sign-in",
  } as const;
}
