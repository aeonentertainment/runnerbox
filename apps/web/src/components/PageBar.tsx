import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import type { RootSearch } from "../lib/search.ts";
import { cn } from "../lib/utils.ts";
import { WIDTH_CLASS, type WorkspacePageWidth } from "./WorkspacePageContainer.tsx";

// What a page under another leads back to.
type Parent = { readonly to: "/runs" | "/runners" | "/settings"; readonly label: string };

// A page's name, after the page it sits in, then its controls, `children`, on the same width as
// the page under it.
export function PageBar({ title, parent, width = "expanded", children }: { title: ReactNode; parent?: Parent | undefined; width?: WorkspacePageWidth; children?: ReactNode }) {
  return (
    <div className={cn("mx-auto flex min-h-11 w-full shrink-0 flex-wrap items-center gap-x-3 gap-y-2 px-5 pt-2 sm:px-6", WIDTH_CLASS[width])}>
      <div className="flex min-w-0 flex-1 items-baseline gap-2">
        {parent ? (
          <>
            <Link to={parent.to} search={(previous: RootSearch) => previous} className="shrink-0 text-muted-foreground hover:text-foreground">
              {parent.label}
            </Link>
            <span aria-hidden className="text-muted-foreground">
              /
            </span>
          </>
        ) : null}
        <h1 className="truncate font-semibold text-[15px]">{title}</h1>
      </div>
      {children ? <div className="flex min-w-0 flex-wrap items-center gap-1.5">{children}</div> : null}
    </div>
  );
}
