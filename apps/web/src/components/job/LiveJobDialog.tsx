import { useAtomValue } from "@effect/atom-react";
import { useState } from "react";
import { useOpenJob } from "../../hooks/useOpenJob.ts";
import { jobName } from "../../lib/format.ts";
import { runnerMachinesAtom, runnerQueueEverywhereAtom } from "../../state/runnerMachines.ts";
import { Dialog, DialogDescription, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog.tsx";
import { type JobPlace, LiveJob } from "./LiveJob.tsx";

function Opened({ jobId, onOpen }: { readonly jobId: number; readonly onOpen: (jobId: number | undefined) => void }) {
  const queues = useAtomValue(runnerQueueEverywhereAtom);
  const machines = useAtomValue(runnerMachinesAtom);
  const running = [...queues].flatMap(([environmentId, queue]) => (queue.running ?? []).map((job) => ({ environmentId, job })));
  const listed = running.find(({ job }) => job.jobId === jobId);
  const placed = listed
    ? machines.flatMap((machine): JobPlace[] => {
        const { install } = machine;
        if (machine.environmentId !== listed.environmentId || !install) return [];
        return install.runners.filter((tile) => tile.runner === listed.job.runner).map((tile) => ({ environmentId: machine.environmentId, machine: machine.name, install, tile }));
      })[0]
    : undefined;
  // The job leaves the queue when it ends, so the dialog keeps the last look it had of it.
  const [last, setLast] = useState(listed ? { ...listed, place: placed ?? null } : null);
  if (listed && (listed.job !== last?.job || (placed && placed.tile !== last.place?.tile))) setLast({ ...listed, place: placed ?? null });
  // A job that was never seen running here, such as one from an old link, has nothing to show.
  if (!last) return null;
  const { job, place } = last;
  // A machine that isn't connected has no queue here, which says nothing about the job.
  const stale = listed ? null : queues.has(last.environmentId) ? "GitHub no longer lists this job as running." : "Not connected to its machine. This is the last look.";
  return (
    <Dialog open onOpenChange={(open) => !open && onOpen(undefined)}>
      <DialogPopup className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{jobName(job)}</DialogTitle>
          <DialogDescription>
            {job.repo}
            {job.ref ? ` ${job.ref}` : ""}
            {place ? `, ${place.tile.kind} ${place.tile.slot} on ${place.machine}` : ""}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <LiveJob job={job} place={place} stale={stale} open={new Set(running.flatMap(({ job: each }) => (each.jobId === undefined ? [] : [each.jobId])))} onOpen={onOpen} />
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

// The dialog a running bay opens: the job in the URL, as live as the queue's last look at GitHub.
// Mounted once on a page that draws bays.
export function LiveJobDialog() {
  const { jobId, open } = useOpenJob();
  return jobId === undefined ? null : <Opened key={jobId} jobId={jobId} onOpen={open} />;
}
