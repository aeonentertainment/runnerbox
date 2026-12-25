import { shellQuote } from "../launcher/docker-command.ts";
import type { InitContext } from "./init-step.ts";

const groupsOf = async ({ system }: InitContext, user?: string) => (await system.run("id", ["-nG", ...(user ? [user] : [])])).stdout.trim().split(/\s+/);

// Whether this login has the libvirt group. One made before the group fix doesn't, though the user is in it now.
export const sessionHasLibvirt = async (context: InitContext) => (await groupsOf(context)).includes("libvirt");

// How to run `argv` with libvirt's group. A login from before the group fix gets it through sg,
// which asks no password of a member; that's tried first, so a refusal stops init with what to do
// rather than failing halfway. sg hands its command to /bin/sh, which may be dash, so `argv` names
// its own interpreter, such as bash.
export async function withLibvirt(context: InitContext, argv: readonly [string, ...string[]]): Promise<{ readonly run: readonly [string, string[]] } | { readonly problem: string }> {
  const [command, ...args] = argv;
  if (await sessionHasLibvirt(context)) return { run: [command, args] };
  if (!(await groupsOf(context, context.probe.user)).includes("libvirt")) return { problem: `${context.probe.user} isn't in the libvirt group, which the machine's fixes add.` };
  const probe = await context.system.run("sg", ["libvirt", "-c", "virsh -c qemu:///system uri"]);
  if (probe.code !== 0) return { problem: "This login started before you joined the libvirt group, and sg couldn't add it. Log out and in again, or restart, then run init again." };
  return { run: ["sg", ["libvirt", "-c", argv.map(shellQuote).join(" ")]] };
}

// Runs `argv` with libvirt's group, its output shown as it goes. Throws what it printed last.
export async function runWithLibvirt(context: InitContext, what: string, argv: readonly [string, ...string[]]) {
  const how = await withLibvirt(context, argv);
  if ("problem" in how) throw new Error(how.problem);
  const [command, args] = how.run;
  const { code, tail } = await context.system.stream(command, args);
  if (code !== 0) throw new Error(`${what} exited with ${code}. Its last lines:\n${tail.join("\n")}`);
}
