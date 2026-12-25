import { useAtomValue } from "@effect/atom-react";
import { useNow } from "../../hooks/useNow.ts";
import { useRunnerMachines } from "../../hooks/useRunnerMachines.ts";
import { combineSince, type MachineAnswer, mornings, sinceWords } from "../../lib/sinceWords.ts";
import { cn } from "../../lib/utils.ts";
import { daysKey, sinceAnswersAtom } from "../../state/since.ts";

const DOT = { bad: "bg-destructive", good: "bg-success", quiet: "bg-muted-foreground" } as const;

// Home's first line: since yesterday morning in this client's time, how much ran on every machine,
// what failed and whether any of it is the owner's, then which runners are down, by the same
// runners the Runners page shows. Counts only: the list under it names the items. Shown once a
// machine's server can say it, and only when there's something to say.
export function SinceLine({ days: range }: { days: number }) {
  const now = useNow(60_000);
  const days = mornings(new Date(now));
  const answers = useAtomValue(sinceAnswersAtom(daysKey(days)));
  const runners = useRunnerMachines(range);
  const line = combineSince(
    days,
    answers.map(
      ({ environmentId, connected, facts, sync }): MachineAnswer => ({
        connected,
        facts,
        sync,
        runners: runners.filter((machine) => machine.environmentId === environmentId).map((machine) => ({ name: machine.name, live: machine.connection === "connected", install: machine.install })),
      }),
    ),
  );
  if (line === null) return null;
  const { tone, text } = sinceWords(line);
  return (
    <p className="flex items-baseline gap-2 px-6 pt-3 pb-1 text-[15px] max-sm:px-4">
      <span aria-hidden className={cn("size-[7px] shrink-0 translate-y-[-1px] rounded-full", DOT[tone])} />
      <span>{text}</span>
    </p>
  );
}
