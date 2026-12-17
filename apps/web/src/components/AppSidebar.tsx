import { useAtom } from "@effect/atom-react";
import { Link, useRouterState } from "@tanstack/react-router";
import { MessageSquareText, Settings } from "lucide-react";
import { useEffect, useState } from "react";
import type { RootSearch } from "../lib/search.ts";
import { chatDockOpenAtom } from "../state/chatDock.ts";
import { useChatDockAvailable } from "./ChatDock.tsx";
import { EnvironmentMenu } from "./EnvironmentMenu.tsx";
import { PlacesNav } from "./PlacesNav.tsx";
import { railFade } from "./railFade.ts";
import { SettingsNav } from "./settings/SettingsNav.tsx";
import { SidebarUpdateSlot } from "./SidebarUpdateSlot.tsx";
import { Sidebar, SidebarFooter, SidebarHeader, SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarRail, useSidebar } from "./ui/sidebar.tsx";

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

// Every page by name, or Settings' sections while it's open, with the environment above and what
// works on any page below.
// It folds to a rail of icons from its edge or with ⌘B, and on a phone it's the sheet the bottom
// bar's Menu opens.
export function AppSidebar() {
  const path = useRouterState({ select: (state) => state.location.pathname });
  const inSettings = path.startsWith("/settings");
  // Where Settings' Back leads: the last page open that wasn't in it.
  const [from, setFrom] = useState("/");
  if (!inSettings && path !== from) setFrom(path);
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
      {inSettings ? <SettingsNav path={path} from={from} /> : <PlacesNav path={path} />}
      <SidebarFooter>
        <SidebarMenu className="gap-px">
          {/* Left out where the dock would be empty: a page with no thread, on a server older than the chat. */}
          {chat ? <ChatRow /> : null}
          <SidebarMenuItem>
            <SidebarMenuButton isActive={inSettings} tooltip="Settings" render={<Link to="/settings" search={(previous: RootSearch) => previous} />}>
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
