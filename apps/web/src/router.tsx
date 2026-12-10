import { createBrowserHistory, createHashHistory, createRootRoute, createRoute, createRouter, redirect } from "@tanstack/react-router";
import { AppShell } from "./components/AppShell.tsx";
import { parseSearch } from "./lib/search.ts";
import { pendingPairing } from "./pairingLink.ts";
import { platformKind } from "./platform.ts";
import { FlakyTestsPage } from "./pages/FlakyTestsPage.tsx";
import { MemoryPage } from "./pages/MemoryPage.tsx";
import { NotificationPage } from "./pages/NotificationPage.tsx";
import { OverviewPage } from "./pages/OverviewPage.tsx";
import { ReviewInsightsPage } from "./pages/ReviewInsightsPage.tsx";
import { PullRequestsPage } from "./pages/PullRequestsPage.tsx";
import { RepositoriesPage } from "./pages/RepositoriesPage.tsx";
import { RunnersPage } from "./pages/RunnersPage.tsx";
import { RunnerSetupPage } from "./pages/RunnerSetupPage.tsx";
import { RunPage } from "./pages/RunPage.tsx";
import { RunsPage } from "./pages/RunsPage.tsx";
import { SettingsPage } from "./pages/SettingsPage.tsx";
import { AlertsSettings } from "./pages/settings/AlertsSettings.tsx";
import { AppearanceSettings } from "./pages/settings/AppearanceSettings.tsx";
import { AboutSettings } from "./pages/settings/AboutSettings.tsx";
import { AccessSettings } from "./pages/settings/AccessSettings.tsx";
import { ProvidersSettings } from "./pages/settings/ProvidersSettings.tsx";
import { ChangesSettings } from "./pages/settings/ChangesSettings.tsx";
import { ConnectionsSettings } from "./pages/settings/ConnectionsSettings.tsx";
import { GitHubSettings } from "./pages/settings/GitHubSettings.tsx";
import { MonitorsSettings } from "./pages/settings/MonitorsSettings.tsx";
import { NotificationsSettings } from "./pages/settings/NotificationsSettings.tsx";
import { ReviewsSettings } from "./pages/settings/ReviewsSettings.tsx";
import { SpeedPage } from "./pages/SpeedPage.tsx";

// A load from a pairing link opens Environments, where the form waits filled in. Otherwise a window
// opened narrow, beside an editor, starts on Runners. Only the app's first route counts, so a launch
// on any other page stays there and home is one click away after that, at any width. The width is
// where the sidebar collapses (SIDEBAR_MOBILE_QUERY in components/ui/sidebar.tsx).
let launched = false;
function onLaunch({ location }: { location: { pathname: string } }) {
  const first = !launched;
  launched = true;
  if (!first) return;
  if (pendingPairing() !== null) throw redirect({ to: "/settings/connections", search: true });
  if (location.pathname === "/" && window.matchMedia("(max-width: 767px)").matches) throw redirect({ to: "/runners", search: true });
}

// The time range and repo live in the URL, so a view can be reloaded or linked as it is.
const rootRoute = createRootRoute({ validateSearch: parseSearch, component: AppShell, beforeLoad: onLaunch });

const settingsRoute = createRoute({ getParentRoute: () => rootRoute, path: "/settings", component: SettingsPage });

const routeTree = rootRoute.addChildren([
  // Overview opens the app.
  createRoute({ getParentRoute: () => rootRoute, path: "/", component: OverviewPage }),
  createRoute({ getParentRoute: () => rootRoute, path: "/inbox/$itemId", component: NotificationPage }),
  createRoute({ getParentRoute: () => rootRoute, path: "/runs", component: RunsPage }),
  createRoute({ getParentRoute: () => rootRoute, path: "/runs/$jobId", component: RunPage }),
  createRoute({ getParentRoute: () => rootRoute, path: "/pulls", component: PullRequestsPage }),
  createRoute({ getParentRoute: () => rootRoute, path: "/pulls/$owner/$name/$number", component: PullRequestsPage }),
  createRoute({ getParentRoute: () => rootRoute, path: "/repos", component: RepositoriesPage }),
  createRoute({ getParentRoute: () => rootRoute, path: "/repos/$owner/$name", component: RepositoriesPage }),
  createRoute({ getParentRoute: () => rootRoute, path: "/insights", component: ReviewInsightsPage }),
  createRoute({ getParentRoute: () => rootRoute, path: "/memory", component: MemoryPage }),
  createRoute({ getParentRoute: () => rootRoute, path: "/speed", component: SpeedPage }),
  createRoute({ getParentRoute: () => rootRoute, path: "/flaky", component: FlakyTestsPage }),
  createRoute({ getParentRoute: () => rootRoute, path: "/runners", component: RunnersPage }),
  createRoute({ getParentRoute: () => rootRoute, path: "/runners/setup", component: RunnerSetupPage }),
  settingsRoute.addChildren([
    createRoute({ getParentRoute: () => settingsRoute, path: "/", beforeLoad: () => { throw redirect({ to: "/settings/providers", search: true }); } }),
    createRoute({ getParentRoute: () => settingsRoute, path: "/providers", component: ProvidersSettings }),
    // Its name before providers, so saved links still land on it.
    createRoute({ getParentRoute: () => settingsRoute, path: "/accounts", beforeLoad: () => { throw redirect({ to: "/settings/providers", search: true }); } }),
    createRoute({ getParentRoute: () => settingsRoute, path: "/connections", component: ConnectionsSettings }),
    createRoute({ getParentRoute: () => settingsRoute, path: "/github", component: GitHubSettings }),
    createRoute({ getParentRoute: () => settingsRoute, path: "/access", component: AccessSettings }),
    createRoute({ getParentRoute: () => settingsRoute, path: "/changes", component: ChangesSettings }),
    createRoute({ getParentRoute: () => settingsRoute, path: "/monitors", component: MonitorsSettings }),
    createRoute({ getParentRoute: () => settingsRoute, path: "/alerts", component: AlertsSettings }),
    createRoute({ getParentRoute: () => settingsRoute, path: "/reviews", component: ReviewsSettings }),
    createRoute({ getParentRoute: () => settingsRoute, path: "/notifications", component: NotificationsSettings }),
    createRoute({ getParentRoute: () => settingsRoute, path: "/appearance", component: AppearanceSettings }),
    createRoute({ getParentRoute: () => settingsRoute, path: "/about", component: AboutSettings }),
  ]),
  // Earlier names, so saved links, and links in threads, still land somewhere.
  // The bell's popover is the list now, so the page that stood in for it opens the Overview.
  createRoute({ getParentRoute: () => rootRoute, path: "/inbox", beforeLoad: () => { throw redirect({ to: "/", search: true }); } }),
  createRoute({ getParentRoute: () => rootRoute, path: "/now", beforeLoad: () => { throw redirect({ to: "/runners", search: true }); } }),
  createRoute({ getParentRoute: () => rootRoute, path: "/item/$itemId", beforeLoad: ({ params }) => { throw redirect({ to: "/inbox/$itemId", params, search: true }); } }),
  createRoute({ getParentRoute: () => rootRoute, path: "/analytics", beforeLoad: () => { throw redirect({ to: "/speed", search: true }); } }),
  createRoute({ getParentRoute: () => rootRoute, path: "/connect", beforeLoad: () => { throw redirect({ to: "/settings/connections", search: true }); } }),
  createRoute({ getParentRoute: () => rootRoute, path: "/reviews", beforeLoad: () => { throw redirect({ to: "/pulls", search: true }); } }),
  createRoute({ getParentRoute: () => rootRoute, path: "/reviews/$owner/$name/$number", beforeLoad: ({ params }) => { throw redirect({ to: "/pulls/$owner/$name/$number", params, search: true }); } }),
]);

// The hosted app has real paths, which its host answers with the app. Hash history works the same
// from the Vite server and the desktop app's bundled files.
export const router = createRouter({ routeTree, history: platformKind === "hosted" ? createBrowserHistory() : createHashHistory() });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
