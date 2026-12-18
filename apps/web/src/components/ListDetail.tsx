import { Link } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import type { ReactNode } from "react";
import { useDefaultLayout } from "react-resizable-panels";
import { useMediaQuery } from "../hooks/useMediaQuery.ts";
import type { RootSearch } from "../lib/search.ts";
import { Button } from "./ui/button.tsx";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "./ui/resizable.tsx";

// A list with the picked row in full beside it, the split draggable and kept per page under `name`.
// Where there's room for one, it's the detail once something is `open`, with a way back to the list
// at `home`, and the list until then.
export function ListDetail({ name, home, open, list, detail }: { name: string; home: "/" | "/pulls"; open: boolean; list: ReactNode; detail: ReactNode }) {
  const narrow = useMediaQuery("max-lg");
  const layout = useDefaultLayout({ id: `runnerbox.${name}`, storage: localStorage });
  if (narrow) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {open ? (
          <>
            <div className="px-3">
              <Button variant="ghost-muted" size="sm" render={<Link to={home} search={(previous: RootSearch) => previous} />}>
                <ArrowLeft /> Back
              </Button>
            </div>
            {detail}
          </>
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto">{list}</div>
        )}
      </div>
    );
  }
  return (
    <ResizablePanelGroup className="min-h-0 flex-1" defaultLayout={layout.defaultLayout} onLayoutChanged={layout.onLayoutChanged}>
      <ResizablePanel id="list" defaultSize={404} minSize={300} maxSize={560} groupResizeBehavior="preserve-pixel-size">
        <div className="h-full overflow-y-auto px-2">{list}</div>
      </ResizablePanel>
      <ResizableHandle aria-label="Resize the list" className="bg-transparent transition-colors hover:bg-border data-[separator=active]:bg-border" />
      <ResizablePanel id="detail" minSize={420} className="flex flex-col">
        {detail}
      </ResizablePanel>
    </ResizablePanelGroup>
  );
}
