import { Fragment, type ReactNode } from "react";
import { PaletteButton } from "./PaletteButton.tsx";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem, WorkspaceBreadcrumbSeparator } from "./WorkspaceBreadcrumb.tsx";
import { WorkspacePageHeader } from "./WorkspacePageHeader.tsx";

// Every page's top bar: its name, after what it sits in on a page such as one run, then the page's
// controls, `children`, and the palette's button on the right.
export function PageBar({ title, trail = [], children }: { title: ReactNode; trail?: ReadonlyArray<string>; children?: ReactNode }) {
  return (
    <WorkspacePageHeader>
      <WorkspaceBreadcrumb ariaLabel="Breadcrumb" className="min-w-0 overflow-hidden">
        {trail.map((crumb) => (
          <Fragment key={crumb}>
            <WorkspaceBreadcrumbItem>{crumb}</WorkspaceBreadcrumbItem>
            <WorkspaceBreadcrumbSeparator />
          </Fragment>
        ))}
        <WorkspaceBreadcrumbItem current>
          <h1 className="truncate">{title}</h1>
        </WorkspaceBreadcrumbItem>
      </WorkspaceBreadcrumb>
      <div className="min-w-0 flex-1" />
      {children ? <div className="flex min-w-0 shrink-0 items-center gap-1.5">{children}</div> : null}
      <PaletteButton />
    </WorkspacePageHeader>
  );
}
