import { Link } from "@tanstack/react-router";
import { isOpen, type Place } from "../lib/places.ts";
import type { RootSearch } from "../lib/search.ts";
import { railFade } from "./railFade.ts";
import { SidebarMenuButton, SidebarMenuItem } from "./ui/sidebar.tsx";

// One page in the sidebar, with how many things wait on it. Folded to the rail, its name is the
// icon's tooltip and the count a dot.
export function PlaceRow({ place: { to, label, icon: Icon }, path, count }: { place: Place; path: string; count: number }) {
  const open = isOpen(to, path);
  return (
    <SidebarMenuItem>
      <SidebarMenuButton isActive={open} tooltip={label} aria-current={open ? "page" : undefined} render={<Link to={to} search={(previous: RootSearch) => previous} />}>
        <Icon />
        <span className={railFade}>{label}</span>
      </SidebarMenuButton>
      {count > 0 ? (
        <>
          <span className={`pointer-events-none absolute inset-y-0 right-(--sidebar-row-content-inset) flex items-center text-sidebar-muted-foreground text-xs tabular-nums ${railFade}`}>{count}</span>
          <span className="pointer-events-none absolute top-1.5 left-5 hidden size-1.5 rounded-full bg-destructive group-data-[collapsible=icon]:block" />
        </>
      ) : null}
    </SidebarMenuItem>
  );
}
