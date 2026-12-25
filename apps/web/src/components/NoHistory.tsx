import { useHistoryReading } from "../hooks/useHistoryReading.ts";

// What a view shows before the server's machine has job history for any repository: what its sync
// from GitHub is doing, or else how to sync one by hand.
export function NoHistory() {
  const { line } = useHistoryReading(undefined);
  return (
    <p className="text-muted-foreground">
      {line ?? (
        <>
          No job history on this machine yet. Run <code className="bg-surface px-1 text-foreground">runnerbox report --repo owner/name</code> there to sync one.
        </>
      )}
    </p>
  );
}
