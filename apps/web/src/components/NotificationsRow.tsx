import { useRouterState } from "@tanstack/react-router";
import { Bell } from "lucide-react";
import { NotificationsPopover, openNotificationId } from "./NotificationsPopover.tsx";
import { railFade } from "./railFade.ts";
import { PopoverTrigger } from "./ui/popover.tsx";
import { SidebarMenuButton, SidebarMenuItem } from "./ui/sidebar.tsx";

// The sidebar's Notifications button, with how many are waiting, or a dot on the rail.
export function NotificationsRow({ count }: { count: number }) {
  const path = useRouterState({ select: (state) => state.location.pathname });
  return (
    <NotificationsPopover side="right">
      <SidebarMenuItem>
        <SidebarMenuButton isActive={openNotificationId(path) !== undefined} tooltip="Notifications" render={<PopoverTrigger />}>
          <Bell />
          <span className={railFade}>Notifications</span>
        </SidebarMenuButton>
        {count > 0 ? (
          <>
            <span className={`pointer-events-none absolute inset-y-0 right-(--sidebar-row-content-inset) flex items-center text-sidebar-muted-foreground text-xs tabular-nums ${railFade}`}>{count}</span>
            <span className="pointer-events-none absolute top-1.5 left-5 hidden size-1.5 rounded-full bg-destructive group-data-[collapsible=icon]:block" />
          </>
        ) : null}
      </SidebarMenuItem>
    </NotificationsPopover>
  );
}
