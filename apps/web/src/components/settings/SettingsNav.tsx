import { Link } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { useSettingsPlaces } from "../../hooks/useSettingsPlaces.ts";
import type { RootSearch } from "../../lib/search.ts";
import { railFade } from "../railFade.ts";
import { SidebarContent, SidebarGroup, SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "../ui/sidebar.tsx";
import { handleSettingsSectionKeyDown } from "./settingsSectionNavigation.ts";

// What the sidebar lists while Settings is open: the way back to the page it was opened from, then
// the sections. Arrow keys move between sections without opening them.
export function SettingsNav({ path, from }: { path: string; from: string }) {
  const groups = useSettingsPlaces();
  return (
    <SidebarContent>
      <SidebarGroup className="pb-3">
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton tooltip="Back" render={<Link to={from} search={(previous: RootSearch) => previous} />}>
              <ArrowLeft />
              <span className={railFade}>Back</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarGroup>
      {/* One key handler over every group, so the arrow keys cross from one group to the next. */}
      <div onKeyDown={handleSettingsSectionKeyDown}>
        {groups.map((group) => (
          <SidebarGroup key={group.sections[0]?.to} className="pt-0 pb-3">
            {group.label ? <h2 className={`px-(--sidebar-row-content-inset) pb-1 text-sidebar-muted-foreground/80 text-xs ${railFade}`}>{group.label}</h2> : null}
            <SidebarMenu className="gap-px">
              {group.sections.map(({ to, label, icon: Icon }) => (
                <SidebarMenuItem key={to}>
                  <SidebarMenuButton
                    data-settings-section={to}
                    aria-current={path === to ? "page" : undefined}
                    isActive={path === to}
                    tooltip={label}
                    render={<Link to={to} search={(previous: RootSearch) => previous} />}
                  >
                    <Icon />
                    <span className={railFade}>{label}</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroup>
        ))}
      </div>
    </SidebarContent>
  );
}
