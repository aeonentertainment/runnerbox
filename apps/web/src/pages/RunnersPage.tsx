import { RUNNERS_QUESTION } from "@runnerbox/contracts";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useStore } from "zustand";
import { LiveJobDialog } from "../components/job/LiveJobDialog.tsx";
import { Episodes } from "../components/runners/Episodes.tsx";
import { LastHour, lastHourNote } from "../components/runners/LastHour.tsx";
import { MachineFilter } from "../components/runners/MachineFilter.tsx";
import { MachineSection } from "../components/runners/MachineSection.tsx";
import { MoveCi } from "../components/runners/MoveCi.tsx";
import { SectionTitle } from "../components/runners/SectionTitle.tsx";
import { WaitingJobs } from "../components/runners/WaitingJobs.tsx";
import { PageBar } from "../components/PageBar.tsx";
import { PageBody } from "../components/PageBody.tsx";
import { RangeMenu } from "../components/RangeMenu.tsx";
import { ThreadColumn } from "../components/ThreadColumn.tsx";
import { Button } from "../components/ui/button.tsx";
import { WorkspacePageContainer } from "../components/WorkspacePageContainer.tsx";
import { useActiveEnvironment } from "../hooks/useEnvironment.ts";
import { useMoveCi } from "../hooks/useMoveCi.ts";
import { useRange } from "../hooks/useRange.ts";
import { baySize } from "../lib/baySize.ts";
import { useAtomValue } from "@effect/atom-react";
import { useRunnerMachines } from "../hooks/useRunnerMachines.ts";
import { type RunnerMachine, runnerQueueEverywhereAtom } from "../state/runnerMachines.ts";
import { capabilitiesAtom } from "../state/connections.ts";
import { formatAge } from "../lib/format.ts";
import { parseSearch, type RootSearch } from "../lib/search.ts";
import { waitingEverywhere } from "../lib/waitingEverywhere.ts";
import { runtime } from "../runtime.ts";
import { usePreferences } from "../state/preferences.ts";

// The agent's question goes to the machine this window is pointed at, so it's offered only there.
type Ask = { readonly send: () => void } | null;

// Every connected machine's runners, live: what each is doing now, its free memory, the last hour
// runner by runner, what's waiting, and what happened, in sentences the server's rules write.
// Narrowed to one machine, the agent can explain it too. Picking a machine also points the window
// at it, as the switcher does, since that's where the agent's thread lives.
export function RunnersPage() {
  const { days } = useRange();
  const { machine: pickedKey } = parseSearch(useSearch({ strict: false }));
  const navigate = useNavigate();
  const setActive = usePreferences((state) => state.setActive);
  const { environment: active } = useActiveEnvironment();
  const machines = useRunnerMachines(days);
  // With one machine there's nothing to narrow, so it's always the one picked.
  const picked = (machines.length === 1 ? machines[0] : machines.find((machine) => machine.key === pickedKey)) ?? null;
  const pick = (machine: RunnerMachine | null) => {
    if (machine) setActive(machine.environmentId);
    void navigate({ to: ".", search: (previous: RootSearch) => ({ ...previous, machine: machine?.key }) });
  };
  const view = (ask: Ask) => <Runners machines={machines} picked={picked} onPick={pick} ask={ask} />;
  // The setup check reads the machine the window points at.
  const canCheckSetup = useAtomValue(capabilitiesAtom(active?.environmentId ?? "")).machineSetup;
  const bar = (
    <PageBar title="Runners">
      {machines.length > 1 ? <MachineFilter machines={machines} picked={picked?.key ?? null} onPick={pick} /> : null}
      {canCheckSetup ? (
        <Button variant="ghost-muted" size="xs" render={<Link to="/runners/setup" search={(previous: RootSearch) => previous} />}>
          Set up
        </Button>
      ) : null}
      <RangeMenu />
    </PageBar>
  );
  const install = picked?.install;
  // Mounted while the install's first answer is still coming, so the page has its shape from the
  // start, and keyed by the install once known, so another install gets its own composer. A machine
  // that won't have one (an older server, no runners, not connected) gets no thread at all.
  const coming = picked !== null && picked.install === null && picked.note === null && picked.connection === "connected";
  if (picked && picked.environmentId === active?.environmentId && (install || coming)) {
    return (
      <>
        {bar}
        <ThreadColumn key={install ? picked.key : picked.environmentId} subject={install ? { _tag: "runners", install: install.install } : null} title="These runners" placeholder="Ask about these runners">
          {(thread) => <WorkspacePageContainer className="gap-9 pb-8 text-[13px]">{view(thread.ready && thread.view.items.length === 0 && thread.permitted && thread.provider?.available ? { send: () => void thread.send(RUNNERS_QUESTION) } : null)}</WorkspacePageContainer>}
        </ThreadColumn>
      </>
    );
  }
  return (
    <>
      {bar}
      <PageBody className="gap-9">{view(null)}</PageBody>
    </>
  );
}

// The page's body, the same in a thread's column or alone.
function Runners({ machines, picked, onPick, ask }: { machines: ReadonlyArray<RunnerMachine>; picked: RunnerMachine | null; onPick: (machine: RunnerMachine | null) => void; ask: Ask }) {
  const { days } = useRange();
  const environments = useStore(runtime.store, (state) => state.environments);
  const queues = useAtomValue(runnerQueueEverywhereAtom);
  // From the window's own environment, whose sign-in to GitHub reads the workflows.
  const moveCi = useMoveCi();
  const shown = picked ? [picked] : machines;
  const several = shown.length > 1;
  const size = baySize(shown);
  const answered = shown.flatMap((machine) => (machine.install ? [{ ...machine, install: machine.install }] : []));
  // Ages on the page are measured from the newest answer, so it renders the same from the same data.
  const now = Math.max(0, ...answered.map((machine) => machine.now));
  // Machines, not installs: one machine can run several.
  const reporting = new Set(answered.map((machine) => machine.environmentId)).size;
  const tiles = answered.filter((machine) => !machine.install.stale).flatMap((machine) => machine.install.runners);
  const running = tiles.filter((tile) => tile.state === "running").length;
  const shownQueues = [...new Set(shown.map((machine) => machine.environmentId))].flatMap((environmentId) => {
    const queue = queues.get(environmentId);
    if (!queue || queue.status === "off") return [];
    const label = environments.find((environment) => environment.environmentId === environmentId)?.label ?? null;
    return [{ key: environmentId, machine: several ? label : null, queue }];
  });
  const waiting = waitingEverywhere(shownQueues);
  const lanes = answered.filter((machine) => machine.install.lanes.length > 0).map((machine) => ({ key: machine.key, name: machine.name, lanes: machine.install.lanes, now: machine.now }));
  const episodes = answered
    .flatMap((machine) => machine.install.episodes.map((episode) => ({ episode, machine: several ? machine.name : null, now: machine.now })))
    .toSorted((a, b) => Date.parse(b.episode.endedAt) - Date.parse(a.episode.endedAt));
  return (
    <>
      <header className="flex flex-col gap-4">
        {answered.length > 0 ? (
          <div className="flex flex-col gap-1 text-[15px] leading-relaxed">
            {answered.map((machine) => (
              <p key={machine.key}>
                {several ? <span className="text-muted-foreground">{machine.name} · </span> : null}
                {machine.install.headline}
              </p>
            ))}
          </div>
        ) : null}
        {ask ? (
          <div>
            <Button onClick={ask.send}>Ask the agent to explain</Button>
          </div>
        ) : null}
        {tiles.length > 0 ? (
          <dl className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4">
            <Fact label="Working" value={`${running} of ${tiles.length}`} detail={reporting > 1 ? `runners on ${reporting} machines` : "runners"} />
            {shownQueues.length > 0 ? <Fact label="Waiting" value={String(waiting.length)} detail={waiting[0] ? `the longest for ${formatAge(waiting[0].job.since, now)}` : "for a runner"} /> : null}
          </dl>
        ) : null}
      </header>
      {moveCi.view !== null && moveCi.view.repos.length > 0 ? <MoveCi view={moveCi.view} runs={moveCi.runs} days={days} setRunner={moveCi.canSet ? moveCi.setRunner : null} /> : null}
      {shown.map((machine) => (
        <MachineSection key={machine.key} machine={machine} running={queues.get(machine.environmentId)?.running ?? []} size={size} onPick={several ? () => onPick(machine) : null} />
      ))}
      {lanes.length > 0 ? (
        <section>
          <SectionTitle note={lastHourNote(lanes)}>The last hour, runner by runner</SectionTitle>
          <LastHour machines={lanes} />
        </section>
      ) : null}
      {shownQueues.length > 0 ? (
        <section>
          <SectionTitle note={waiting.length === 1 ? "1 job" : `${waiting.length} jobs`}>Waiting for a runner</SectionTitle>
          <WaitingJobs queues={shownQueues} now={now} />
        </section>
      ) : null}
      {answered.length > 0 ? (
        <section>
          <SectionTitle note={`the last ${days === 1 ? "day" : `${days} days`}, newest first`}>What happened</SectionTitle>
          <Episodes episodes={episodes} />
        </section>
      ) : null}
      <LiveJobDialog />
    </>
  );
}

function Fact({ label, value, detail }: { label: string; value: string; detail: string }) {
  return (
    <div className="flex flex-col">
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd className="font-medium text-2xl tabular-nums leading-tight">{value}</dd>
      <dd className="text-muted-foreground text-xs">{detail}</dd>
    </div>
  );
}
