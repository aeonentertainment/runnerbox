import type { InitContext } from "./init-step.ts";

const groupsOf = async ({ system }: InitContext, user?: string) => (await system.run("id", ["-nG", ...(user ? [user] : [])])).stdout.trim().split(/\s+/);

// Whether this login has the libvirt group. One made before the group fix doesn't, though the user is in it now.
export const sessionHasLibvirt = async (context: InitContext) => (await groupsOf(context)).includes("libvirt");

// The command line that runs `command` with libvirt's group. A login from before the group fix gets
// it through sg, which asks no password of a member; that's tried first, so a refusal stops init
// with what to do rather than failing halfway.
export async function withLibvirt(context: InitContext, command: string): Promise<{ readonly run: readonly [string, string[]] } | { readonly problem: string }> {
  if (await sessionHasLibvirt(context)) return { run: ["bash", ["-c", command]] };
  if (!(await groupsOf(context, context.probe.user)).includes("libvirt")) return { problem: `${context.probe.user} isn't in the libvirt group, which the machine's fixes add.` };
  const probe = await context.system.run("sg", ["libvirt", "-c", "virsh -c qemu:///system uri"]);
  if (probe.code !== 0) return { problem: "This login started before you joined the libvirt group, and sg couldn't add it. Log out and in again, or restart, then run init again." };
  return { run: ["sg", ["libvirt", "-c", command]] };
}
