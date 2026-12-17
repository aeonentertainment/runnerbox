import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { Ellipsis, Settings } from "lucide-react";
import { useServerCapabilities } from "../hooks/useServerCapabilities.ts";
import { useWaitingCount } from "../hooks/useWaitingCount.ts";
import { INSIGHTS, isOpen, PLACES } from "../lib/places.ts";
import type { RootSearch } from "../lib/search.ts";
import { inSettings } from "../lib/settingsPlaces.ts";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "./ui/menu.tsx";

const keep = (previous: RootSearch) => previous;
const ITEM = "relative flex min-w-0 flex-1 flex-col items-center gap-0.5 pt-2 pb-1.5 text-[11px] text-muted-foreground outline-none aria-[current=page]:text-foreground data-popup-open:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&_svg]:size-5";

// A phone's everyday pages along the bottom, with the rest under More. Home is marked while
// anything needs the owner.
export function BottomBar() {
  const path = useRouterState({ select: (state) => state.location.pathname });
  const navigate = useNavigate();
  const { reviews } = useServerCapabilities();
  const waiting = useWaitingCount();
  const shown = (place: { readonly reviews: boolean }) => reviews || !place.reviews;
  return (
    <nav aria-label="Main" className="flex shrink-0 bg-card pb-[env(safe-area-inset-bottom)] md:hidden">
      {PLACES.filter(shown).map(({ to, label, icon: Icon }) => (
        <Link key={to} to={to} search={keep} className={ITEM} aria-current={isOpen(to, path) ? "page" : undefined}>
          <Icon />
          <span className="max-w-full truncate">{label}</span>
          {to === "/" && waiting > 0 ? <span className="pointer-events-none absolute top-1.5 left-[calc(50%+8px)] size-1.5 rounded-full bg-destructive" /> : null}
        </Link>
      ))}
      <Menu>
        <MenuTrigger className={ITEM} aria-current={inSettings(path) || INSIGHTS.some((place) => isOpen(place.to, path)) ? "page" : undefined}>
          <Ellipsis />
          More
        </MenuTrigger>
        <MenuPopup side="top" align="end" className="min-w-48">
          {INSIGHTS.filter(shown).map(({ to, label, icon: Icon }) => (
            <MenuItem key={to} onClick={() => void navigate({ to, search: keep })}>
              <Icon /> {label}
            </MenuItem>
          ))}
          <MenuSeparator />
          <MenuItem onClick={() => void navigate({ to: "/settings", search: keep })}>
            <Settings /> Settings
          </MenuItem>
        </MenuPopup>
      </Menu>
    </nav>
  );
}
