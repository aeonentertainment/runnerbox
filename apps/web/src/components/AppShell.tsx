import { Outlet, useRouterState } from "@tanstack/react-router";
import { useAtom } from "@effect/atom-react";
import { type CSSProperties, useEffect } from "react";
import { useStore } from "zustand";
import { useActiveEnvironment } from "../hooks/useEnvironment.ts";
import { useNeedsYouNotifications } from "../hooks/useNeedsYouNotifications.ts";
import { FirstRunPage } from "../pages/FirstRunPage.tsx";
import { PanelAnimationSuppressionProvider, usePanelAnimationSettings, usePanelNavigationSuppression } from "../panelAnimations.ts";
import { appAtomRegistry } from "../rpc/atomRegistry.ts";
import { runtime } from "../runtime.ts";
import { useFirstRunPaired } from "../state/firstRunPaired.ts";
import { BottomBar } from "./BottomBar.tsx";
import { ChatDock } from "./ChatDock.tsx";
import { CommandPalette } from "./CommandPalette.tsx";
import { Motion } from "./Motion.tsx";
import { ConnectionNotice } from "./ConnectionNotice.tsx";
import { chatDockOpenAtom } from "../state/chatDock.ts";
import { commandPaletteOpenAtom } from "../state/commandPalette.ts";
import { TopBar } from "./TopBar.tsx";
import { ToastProvider } from "./ui/toast.tsx";
import { TooltipProvider } from "./ui/tooltip.tsx";

// Every page under one bar that names them all, held to the window so each scrolls inside it. On a
// phone the everyday pages are along the bottom.
export function AppShell() {
  const loaded = useStore(runtime.store, (state) => state.loaded);
  const { environment } = useActiveEnvironment();
  const path = useRouterState({ select: (state) => state.location.pathname });
  const firstRunHolds = useFirstRunPaired((state) => state.pairing || state.paired !== null);
  const [commandOpen, setCommandOpen] = useAtom(commandPaletteOpenAtom);
  // As T3 Code's AppSidebarLayout: panels ease open and shut, except under reduced motion and for
  // the two frames after a route change, so a new page never animates in.
  const { active: panelAnimationsActive, durationMs: panelAnimationDurationMs } = usePanelAnimationSettings();
  const panelAnimationsSuppressed = usePanelNavigationSuppression(path);
  useNeedsYouNotifications();
  // Cmd+K or Ctrl+K opens the palette from anywhere, and Cmd+J or Ctrl+J the chat: a key press is
  // outside React.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.isComposing) return;
      // By the key's place, so it works on any layout; a held key toggles once.
      const toggled = event.code === "KeyK" ? commandPaletteOpenAtom : event.code === "KeyJ" ? chatDockOpenAtom : null;
      if (toggled === null) return;
      event.preventDefault();
      if (event.repeat) return;
      appAtomRegistry.update(toggled, (open) => !open);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  if (!loaded) return null;
  // Pairing comes first: without an environment there's nothing to put in the sidebar. The first-run
  // page keeps the window from when it starts a pairing, whose save would otherwise show the app
  // for a moment, until the machine it paired is opened, so it can say what that pairing allows.
  if ((!environment || firstRunHolds) && !path.startsWith("/settings")) return <FirstRunPage />;
  return (
    <Motion>
      <TooltipProvider>
        <ToastProvider>
          {/* Held to the window, so a long thread scrolls inside its column and the composer stays in view. */}
          <PanelAnimationSuppressionProvider value={panelAnimationsSuppressed}>
            <div
            className="flex h-svh flex-col bg-background"
            data-panel-animations={panelAnimationsActive && !panelAnimationsSuppressed ? "true" : "false"}
            style={{ "--panel-animation-duration": `${panelAnimationDurationMs}ms` } as CSSProperties}
          >
            {/* The first stop for Tab. The app routes by the URL's hash, so it moves focus rather than linking to #main. */}
            <button
              type="button"
              className="sr-only focus-visible:not-sr-only focus-visible:fixed focus-visible:top-2 focus-visible:left-2 focus-visible:z-50 focus-visible:rounded-md focus-visible:bg-background focus-visible:px-3 focus-visible:py-1.5 focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => document.getElementById("main")?.focus()}
            >
              Skip to content
            </button>
            <TopBar />
            <ConnectionNotice />
            {/* The page keeps its own column, and the chat docks beside it. */}
            <div className="flex min-h-0 flex-1">
              <main id="main" tabIndex={-1} className="flex min-w-0 flex-1 flex-col outline-none">
                <Outlet />
              </main>
              <ChatDock />
            </div>
            <BottomBar />
          </div>
        </PanelAnimationSuppressionProvider>
          <CommandPalette open={commandOpen} onOpenChange={setCommandOpen} />
        </ToastProvider>
      </TooltipProvider>
    </Motion>
  );
}
