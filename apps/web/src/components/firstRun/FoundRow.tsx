import type { ReactNode } from "react";

// One thing the first-run page found, as a large row: what it is, a line on its state, and its own
// action. Anything under the row, such as a sign-in's relay field, goes in `children`.
export function FoundRow({ icon, title, detail, action, children }: { icon: ReactNode; title: ReactNode; detail: ReactNode; action?: ReactNode; children?: ReactNode }) {
  return (
    <li className="flex flex-col gap-2.5 rounded-2xl bg-card px-3.5 py-3">
      <div className="flex items-center gap-3">
        <span aria-hidden className="grid size-9.5 shrink-0 place-items-center rounded-[11px] bg-secondary text-foreground [&_svg]:size-4.5">
          {icon}
        </span>
        <div className="min-w-0 flex-1">
          <div className="break-words font-medium">{title}</div>
          <div className="text-[13px] text-muted-foreground">{detail}</div>
        </div>
        {action}
      </div>
      {children}
    </li>
  );
}
