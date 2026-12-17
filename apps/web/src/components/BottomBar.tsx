import { Link, useRouterState } from "@tanstack/react-router";
import { Menu } from "lucide-react";
import { useServerCapabilities } from "../hooks/useServerCapabilities.ts";
import { useWaitingCount } from "../hooks/useWaitingCount.ts";
import { isOpen, PLACES } from "../lib/places.ts";
import type { RootSearch } from "../lib/search.ts";
import { cn } from "../lib/utils.ts";
import { useSidebar } from "./ui/sidebar.tsx";

const ITEM = "relative flex min-w-0 flex-1 flex-col items-center gap-0.5 pt-2 pb-1.5 text-[11px] text-muted-foreground aria-[current=page]:text-foreground aria-expanded:text-foreground [&_svg]:size-5";

// A phone's everyday pages along the bottom. Menu opens the whole sidebar over the page, where the
// rest are. Needs you is marked while anything does.
export function BottomBar({ className }: { className?: string }) {
  const path = useRouterState({ select: (state) => state.location.pathname });
  const { reviews } = useServerCapabilities();
  const waiting = useWaitingCount();
  const { openMobile, setOpenMobile } = useSidebar();
  return (
    <nav aria-label="Main pages" className={cn("flex shrink-0 bg-sidebar pb-[env(safe-area-inset-bottom)]", className)}>
      {PLACES.work.pages
        .filter((page) => reviews || !page.reviews)
        .map(({ to, label, icon: Icon }) => (
          <Link key={to} to={to} search={(previous: RootSearch) => previous} className={ITEM} aria-current={isOpen(to, path) ? "page" : undefined}>
            <Icon />
            <span className="max-w-full truncate">{label}</span>
            {to === "/" && waiting > 0 ? <span className="pointer-events-none absolute top-1.5 left-[calc(50%+8px)] size-1.5 rounded-full bg-destructive" /> : null}
          </Link>
        ))}
      <button type="button" className={ITEM} aria-expanded={openMobile} onClick={() => setOpenMobile(true)}>
        <Menu />
        Menu
      </button>
    </nav>
  );
}
