import { useAtom } from "@effect/atom-react";
import { Link, useRouterState } from "@tanstack/react-router";
import { MessageSquareText, Settings } from "lucide-react";
import { useEffect } from "react";
import { useServerCapabilities } from "../hooks/useServerCapabilities.ts";
import { useWaitingCount } from "../hooks/useWaitingCount.ts";
import { PLACES } from "../lib/places.ts";
import type { RootSearch } from "../lib/search.ts";
import { chatDockOpenAtom } from "../state/chatDock.ts";
import { useChatDockAvailable } from "./ChatDock.tsx";
import { EnvironmentMenu } from "./EnvironmentMenu.tsx";
import { NotificationsRow } from "./NotificationsRow.tsx";
import { PlaceRow } from "./PlaceRow.tsx";
import { railFade } from "./railFade.ts";
import { SidebarUpdateSlot } from "./SidebarUpdateSlot.tsx";
import { Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarHeader, SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarRail, useSidebar } from "./ui/sidebar.tsx";

// Opens and closes the docked chat. A button, not a page: the chat sits beside whichever page is open.
function ChatRow() {
  const [open, setOpen] = useAtom(chatDockOpenAtom);
  return (
    <SidebarMenuItem>
      <SidebarMenuButton isActive={open} aria-pressed={open} tooltip="Chat (⌘J)" onClick={() => setOpen(!open)}>
        <MessageSquareText />
        <span className={railFade}>Chat</span>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

// Every page by name, in three groups, with the environment above and what works on any page below.
// It folds to a rail of icons from its edge or with ⌘B, and on a phone it's the sheet the bottom
// bar's Menu opens.
export function AppSidebar() {
  const path = useRouterState({ select: (state) => state.location.pathname });
  const waiting = useWaitingCount();
  const { reviews } = useServerCapabilities();
  const chat = useChatDockAvailable();
  const { setOpenMobile, toggleSidebar } = useSidebar();
  // A key press is outside React. The composer's own ⌘B, for bold, is already handled by then.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "b" || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.defaultPrevented) return;
      event.preventDefault();
      toggleSidebar();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggleSidebar]);
  // The sheet covers the page, so going somewhere from it closes it. The router is outside React.
  useEffect(() => setOpenMobile(false), [path, setOpenMobile]);
  return (
    <Sidebar aria-label="Navigation" collapsible="icon" className="group-data-[side=left]:border-r-0">
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <EnvironmentMenu />
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        {Object.entries(PLACES).map(([key, { label, pages }]) => {
          const shown = pages.filter((page) => reviews || !page.reviews);
          if (shown.length === 0) return null;
          return (
            <SidebarGroup key={key} className="pb-3">
              {label ? <h2 className={`px-(--sidebar-row-content-inset) pb-1 text-sidebar-muted-foreground/80 text-xs ${railFade}`}>{label}</h2> : null}
              <SidebarMenu className="gap-px">
                {shown.map((page) => (
                  <PlaceRow key={page.to} place={page} path={path} />
                ))}
              </SidebarMenu>
            </SidebarGroup>
          );
        })}
      </SidebarContent>
      <SidebarFooter>
        <SidebarMenu className="gap-px">
          {/* Left out where the dock would be empty: a page with no thread, on a server older than the chat. */}
          {chat ? <ChatRow /> : null}
          <NotificationsRow count={waiting} />
          <SidebarMenuItem>
            <SidebarMenuButton isActive={path.startsWith("/settings")} tooltip="Settings" render={<Link to="/settings" search={(previous: RootSearch) => previous} />}>
              <Settings />
              <span className={railFade}>Settings</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
        <SidebarUpdateSlot />
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}
