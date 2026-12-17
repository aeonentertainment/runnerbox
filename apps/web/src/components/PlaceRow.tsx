import { Link } from "@tanstack/react-router";
import { isOpen, type Place } from "../lib/places.ts";
import type { RootSearch } from "../lib/search.ts";
import { railFade } from "./railFade.ts";
import { SidebarMenuButton, SidebarMenuItem } from "./ui/sidebar.tsx";

// One page in the sidebar. Folded to the rail, its name is the icon's tooltip.
export function PlaceRow({ place: { to, label, icon: Icon }, path }: { place: Place; path: string }) {
  const open = isOpen(to, path);
  return (
    <SidebarMenuItem>
      <SidebarMenuButton isActive={open} tooltip={label} aria-current={open ? "page" : undefined} render={<Link to={to} search={(previous: RootSearch) => previous} />}>
        <Icon />
        <span className={railFade}>{label}</span>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}
