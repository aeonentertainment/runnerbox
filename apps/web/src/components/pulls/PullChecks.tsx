import { useAtomValue } from "@effect/atom-react";
import type { Check, PullRequest } from "@runnerbox/contracts";
import { Link } from "@tanstack/react-router";
import { useRange } from "../../hooks/useRange.ts";
import { checkStateWords, checkTime } from "../../lib/checkWords.ts";
import { inboxRows } from "../../lib/inboxRows.ts";
import { machineFailureFor } from "../../lib/machineFailure.ts";
import type { RootSearch } from "../../lib/search.ts";
import { inboxesAtom } from "../../state/inbox.ts";
import { CheckMark } from "./CheckMark.tsx";
import { SectionLabel } from "./SectionLabel.tsx";

const keepSearch = (previous: RootSearch) => previous;

// What's beside a check's name: how long it took, or why it has no time.
const said = (check: Check) => checkTime(check) ?? (check.state === "passed" || check.state === "failed" ? "" : checkStateWords[check.state]);

// An opened pull request's checks by name, with their state and time, and, for one that failed
// because of a machine, the item that says so, from Needs you's list across every machine.
// Each machine's copy is looked in, since only one may hold an attempt on the head commit.
export function PullChecks({ pull }: { pull: PullRequest }) {
  const { days } = useRange();
  const all = inboxRows(useAtomValue(inboxesAtom(days))).all.flatMap((row) => row.copies.map((copy) => copy.item));
  const checks = pull.checks ?? [];
  const failures = checks.flatMap((check) => {
    const item = machineFailureFor(pull, check, all);
    return item === null ? [] : [item];
  });
  return (
    <div>
      <SectionLabel>Checks</SectionLabel>
      {pull.checks === undefined ? (
        <p className="text-muted-foreground">This server doesn't report checks yet. Update it from Settings, under About.</p>
      ) : checks.length === 0 ? (
        <p className="text-muted-foreground">No checks on the newest commit yet.</p>
      ) : (
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(15rem,1fr))] gap-x-8 gap-y-1">
          {checks.map((check) => (
            <li key={`${check.workflow}\0${check.name}`} className="flex items-center gap-2" title={check.workflow ?? undefined}>
              <CheckMark state={check.state} />
              <span className="min-w-0 flex-1 truncate">{check.name}</span>
              <span className="text-muted-foreground tabular-nums">{said(check)}</span>
            </li>
          ))}
        </ul>
      )}
      {failures.map((item) => (
        <p key={item.id} className="pt-1 text-muted-foreground">
          {item.title}.{" "}
          <Link to="/inbox/$itemId" params={{ itemId: item.id }} search={keepSearch} className="underline underline-offset-2 hover:text-foreground">
            See why
          </Link>
        </p>
      ))}
    </div>
  );
}
