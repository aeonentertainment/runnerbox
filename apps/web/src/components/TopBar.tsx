import { useAtom, useAtomSet } from "@effect/atom-react";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { ChevronDown, MessageSquareText } from "lucide-react";
import { useServerCapabilities } from "../hooks/useServerCapabilities.ts";
import { useWaitingCount } from "../hooks/useWaitingCount.ts";
import { INSIGHTS, isOpen, PLACES } from "../lib/places.ts";
import type { RootSearch } from "../lib/search.ts";
import { inSettings } from "../lib/settingsPlaces.ts";
import { chatDockOpenAtom } from "../state/chatDock.ts";
import { commandPaletteOpenAtom } from "../state/commandPalette.ts";
import { useChatDockAvailable } from "./ChatDock.tsx";
import { ConnectAccount } from "./ConnectAccount.tsx";
import { EnvironmentMenu } from "./EnvironmentMenu.tsx";
import { Button } from "./ui/button.tsx";
import { Kbd } from "./ui/kbd.tsx";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "./ui/menu.tsx";
import { UpdateEverything } from "./update/UpdateEverything.tsx";

const keep = (previous: RootSearch) => previous;
const PLACE = "flex items-center gap-1.5 rounded-md px-3 py-1.5 text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-[current=page]:bg-accent aria-[current=page]:text-foreground";

// The app's one bar: the environment on the left, the pages in the middle, and what works on any
// page on the right. On a phone the pages are along the bottom instead (BottomBar).
export function TopBar() {
  const path = useRouterState({ select: (state) => state.location.pathname });
  const navigate = useNavigate();
  const { reviews } = useServerCapabilities();
  const waiting = useWaitingCount();
  const chat = useChatDockAvailable();
  const [chatOpen, setChatOpen] = useAtom(chatDockOpenAtom);
  const openPalette = useAtomSet(commandPaletteOpenAtom);
  const current = (open: boolean) => (open ? "page" : undefined);
  const shown = (place: { readonly reviews: boolean }) => reviews || !place.reviews;
  return (
    <header className="grid h-14 shrink-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-4 px-4 text-sm max-md:grid-cols-[minmax(0,1fr)_auto] sm:px-6">
      <div className="flex min-w-0">
        <EnvironmentMenu />
      </div>
      <nav aria-label="Main" className="flex items-center gap-1 max-md:hidden">
        {PLACES.filter(shown).map(({ to, label }) => (
          <Link key={to} to={to} search={keep} className={PLACE} aria-current={current(isOpen(to, path))}>
            {label}
            {to === "/" && waiting > 0 ? (
              <span className="text-muted-foreground text-xs tabular-nums" aria-label={`${waiting} need you`}>
                {waiting}
              </span>
            ) : null}
          </Link>
        ))}
        <Menu>
          <MenuTrigger className={`${PLACE} data-popup-open:text-foreground`} aria-current={current(INSIGHTS.some((place) => isOpen(place.to, path)))}>
            Insights <ChevronDown className="size-3.5" />
          </MenuTrigger>
          <MenuPopup align="start" className="min-w-44">
            {INSIGHTS.filter(shown).map(({ to, label, icon: Icon }) => (
              <MenuItem key={to} onClick={() => void navigate({ to, search: keep })}>
                <Icon /> {label}
              </MenuItem>
            ))}
          </MenuPopup>
        </Menu>
        <Link to="/settings" search={keep} className={PLACE} aria-current={current(inSettings(path))}>
          Settings
        </Link>
      </nav>
      <div className="flex items-center justify-end gap-1">
        <UpdateEverything />
        {chat ? (
          <Button variant="ghost-muted" size="sm" aria-pressed={chatOpen} data-pressed={chatOpen ? "" : undefined} title="Chat (⌘J)" onClick={() => setChatOpen(!chatOpen)}>
            <MessageSquareText /> <span className="max-lg:sr-only">Chat</span>
          </Button>
        ) : null}
        <Button variant="ghost-muted" size="sm" onClick={() => openPalette(true)}>
          Search <Kbd className="max-md:hidden">⌘K</Kbd>
        </Button>
        <ConnectAccount compact />
      </div>
    </header>
  );
}
