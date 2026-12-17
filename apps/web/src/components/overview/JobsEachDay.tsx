import type { DayTotals } from "@runnerbox/contracts";
import { addTotals } from "../../lib/addTotals.ts";
import { DayBars } from "./DayBars.tsx";
import type { MachineDays } from "./machineDays.ts";
import { percentText } from "./durationWords.ts";
import { OverviewSection } from "./OverviewSection.tsx";
import { RankedList } from "./RankedList.tsx";

// Jobs that passed and failed each day, and each machine's share of them.
export function JobsEachDay({ days, byMachine, range }: { days: ReadonlyArray<DayTotals>; byMachine: ReadonlyArray<MachineDays>; range: string }) {
  const total = addTotals(days);
  const machines = byMachine.map((machine) => ({ ...machine, totals: addTotals(machine.days) })).filter((machine) => machine.totals.jobs > 0);
  return (
    <OverviewSection title="Jobs each day" aside={`${total.jobs.toLocaleString()} ${range.toLowerCase()}`}>
      {total.jobs === 0 ? (
        <p className="text-muted-foreground">No jobs ran {range.toLowerCase()}.</p>
      ) : (
        <DayBars
          days={days.map((day) => day.day)}
          series={[
            { key: "passed", label: "Passed", color: "color-mix(in srgb, var(--foreground) 30%, transparent)", values: days.map((day) => day.passed) },
            { key: "failed", label: "Failed", color: "var(--destructive)", values: days.map((day) => day.failed) },
          ]}
          label="Jobs each day, passed and failed"
        />
      )}
      <RankedList
        heading="By machine"
        rows={machines
          .toSorted((a, b) => b.totals.jobs - a.totals.jobs)
          .map(({ environmentId, label, totals }) => {
            const passed = percentText(totals.passed, totals.passed + totals.failed);
            return { key: environmentId, label, value: `${totals.jobs.toLocaleString()} jobs${passed ? ` · ${passed} passed` : ""}` };
          })}
      />
    </OverviewSection>
  );
}
