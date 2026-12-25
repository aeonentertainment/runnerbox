import { useState } from "react";
import { useStore } from "zustand";
import { runtime } from "../runtime.ts";
import { Button } from "./ui/button.tsx";

// Why the saved machines can't be read or written, with a way out that needs no terminal: the file
// is renamed aside, never deleted, and the list starts empty. Shows nothing while the catalog is fine.
export function CatalogProblem({ className }: { className?: string }) {
  const problem = useStore(runtime.store, (state) => state.catalogProblem);
  const [movedTo, setMovedTo] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [moving, setMoving] = useState(false);
  if (movedTo !== null && problem === null) {
    return <p className={className}>The unreadable file is kept at <span className="font-mono">{movedTo}</span>. Saved machines start empty, so pair them again.</p>;
  }
  if (problem === null) return null;
  const setAside = () => {
    setMoving(true);
    setFailed(null);
    runtime
      .setAsideCatalog()
      .then(setMovedTo, (error: unknown) => setFailed(error instanceof Error ? error.message : String(error)))
      .finally(() => setMoving(false));
  };
  return (
    <div className={className}>
      <p className="text-destructive">{problem}</p>
      {runtime.canSetAsideCatalog ? (
        <div className="flex items-center gap-3 pt-1">
          <Button size="xs" variant="outline" disabled={moving} onClick={setAside}>
            Set it aside and start empty
          </Button>
          <span className="text-muted-foreground">Renames the file with today's date. Nothing is deleted.</span>
        </div>
      ) : null}
      {failed !== null ? <p className="text-destructive">{failed}</p> : null}
    </div>
  );
}
