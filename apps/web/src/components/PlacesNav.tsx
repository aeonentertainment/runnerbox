import { useServerCapabilities } from "../hooks/useServerCapabilities.ts";
import { useWaitingCount } from "../hooks/useWaitingCount.ts";
import { PLACES } from "../lib/places.ts";
import { PlaceRow } from "./PlaceRow.tsx";
import { railFade } from "./railFade.ts";
import { SidebarContent, SidebarGroup, SidebarMenu } from "./ui/sidebar.tsx";

// Every page by name, in three groups.
export function PlacesNav({ path }: { path: string }) {
  const waiting = useWaitingCount();
  const { reviews } = useServerCapabilities();
  return (
    <SidebarContent>
      {Object.entries(PLACES).map(([key, { label, pages }]) => {
        const shown = pages.filter((page) => reviews || !page.reviews);
        if (shown.length === 0) return null;
        return (
          <SidebarGroup key={key} className="pb-3">
            {label ? <h2 className={`px-(--sidebar-row-content-inset) pb-1 text-sidebar-muted-foreground/80 text-xs ${railFade}`}>{label}</h2> : null}
            <SidebarMenu className="gap-px">
              {shown.map((page) => (
                <PlaceRow key={page.to} place={page} path={path} count={page.to === "/" ? waiting : 0} />
              ))}
            </SidebarMenu>
          </SidebarGroup>
        );
      })}
    </SidebarContent>
  );
}
