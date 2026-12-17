import { Skeleton } from "../ui/skeleton.tsx";

// A machine before its first answer, in the shape it will take: its runners' lanes, then its memory.
export function MachineGhost() {
  return (
    <div role="status" aria-label="Loading runners" className="flex flex-col gap-1">
      {[0, 1, 2].map((lane) => (
        <Skeleton key={lane} className="h-6 rounded-[3px]" />
      ))}
      <Skeleton className="mt-2 h-16 rounded-[3px]" />
    </div>
  );
}
