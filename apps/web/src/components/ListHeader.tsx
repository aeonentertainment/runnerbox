import type { ReactNode } from "react";

// The top of a page's list: what it lists, a note beside it, and the list's controls under both.
export function ListHeader({ title, note, children }: { title: string; note?: ReactNode; children?: ReactNode }) {
  return (
    <header className="flex flex-col gap-2 px-4.5 pt-3 pb-2">
      <div className="flex items-baseline justify-between gap-3">
        <h1 className="font-semibold text-[15px]">{title}</h1>
        {note ? <span className="text-muted-foreground text-xs">{note}</span> : null}
      </div>
      {children ? <div className="flex flex-wrap items-center gap-1.5">{children}</div> : null}
    </header>
  );
}
