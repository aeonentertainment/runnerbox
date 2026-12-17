import type { ReactNode } from "react";
import { useDefaultLayout } from "react-resizable-panels";
import { useMediaQuery } from "../hooks/useMediaQuery.ts";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "./ui/resizable.tsx";

// A list with the picked row in full beside it, the split draggable and kept per page under `name`.
// Where there's room for one, it's the detail once something is `open`, and the list until then.
export function ListDetail({ name, open, list, detail }: { name: string; open: boolean; list: ReactNode; detail: ReactNode }) {
  const narrow = useMediaQuery("max-lg");
  const layout = useDefaultLayout({ id: `runnerbox.${name}`, storage: localStorage });
  if (narrow) return <div className="flex min-h-0 flex-1 flex-col">{open ? detail : <div className="min-h-0 flex-1 overflow-y-auto">{list}</div>}</div>;
  return (
    <ResizablePanelGroup className="min-h-0 flex-1" defaultLayout={layout.defaultLayout} onLayoutChanged={layout.onLayoutChanged}>
      <ResizablePanel id="list" defaultSize={340} minSize={260} maxSize={520} groupResizeBehavior="preserve-pixel-size" className="bg-card/50">
        <div className="h-full overflow-y-auto">{list}</div>
      </ResizablePanel>
      <ResizableHandle className="bg-transparent transition-colors hover:bg-border data-[separator=active]:bg-border" />
      <ResizablePanel id="detail" minSize={420} className="flex flex-col">
        {detail}
      </ResizablePanel>
    </ResizablePanelGroup>
  );
}
