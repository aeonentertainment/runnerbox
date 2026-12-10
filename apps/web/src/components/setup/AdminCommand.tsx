import type { RootFixes } from "@runnerbox/contracts";
import { CommandToCopy } from "../CommandToCopy.tsx";
import { SectionTitle } from "../runners/SectionTitle.tsx";

// The one command that applies every fix needing root, for the person to run on the machine. The
// app never runs it: root comes from their own sudo. The script is what it would run now.
export function AdminCommand({ rootFixes }: { rootFixes: RootFixes }) {
  return (
    <section className="flex flex-col gap-2">
      <SectionTitle note={rootFixes.fixes.join(", ")}>Admin command</SectionTitle>
      <p>Run it once in a terminal on this machine. It checks again, asks for your password once, and applies only what's still needed, so running it twice is safe.</p>
      <CommandToCopy command={rootFixes.command} name="the admin command" />
      <details>
        <summary className="cursor-default text-muted-foreground text-xs">What it runs as root</summary>
        <pre className="overflow-x-auto pt-2 font-mono text-xs leading-relaxed">{rootFixes.script}</pre>
      </details>
    </section>
  );
}
