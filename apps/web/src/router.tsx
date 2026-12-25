import { createBrowserHistory, createHashHistory, createRootRoute, createRoute, createRouter, redirect } from "@tanstack/react-router";
import { AppShell } from "./components/AppShell.tsx";
import { WaitingForServer } from "./components/WaitingForServer.tsx";
import { parseSearch } from "./lib/search.ts";
import { pendingPairing } from "./pairingLink.ts";
import { platformKind } from "./platform.ts";
import { linksToItself } from "./state/servedPairing.ts";
import { FlakyTestsPage } from "./pages/FlakyTestsPage.tsx";
import { MemoryPage } from "./pages/MemoryPage.tsx";
import { NeedsYouPage } from "./pages/NeedsYouPage.tsx";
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

// A load from a pairing link opens Environments, where the form waits filled in, unless the link
// names the server that served this page, which pairs by itself. Only the app's first route counts.
let launched = false;
function onLaunch() {
  const first = !launched;
  launched = true;
  if (first && pendingPairing() !== null && !linksToItself()) throw redirect({ to: "/settings/connections", search: true });
}

// The time range and repo live in the URL, so a view can be reloaded or linked as it is.
const rootRoute = createRootRoute({ validateSearch: parseSearch, component: AppShell, beforeLoad: onLaunch });

// Settings' sections share its layout, those outside "/settings" included.
const settingsLayout = createRoute({ getParentRoute: () => rootRoute, id: "settings-layout", component: SettingsPage });
const settingsRoute = createRoute({ getParentRoute: () => settingsLayout, path: "/settings" });

// Pages with nothing to show until a server answers. The rest say so in their own words, or are
// about this app.
const everyMachine = createRoute({ getParentRoute: () => rootRoute, id: "every-machine", component: () => <WaitingForServer everyMachine /> });
const oneMachine = createRoute({ getParentRoute: () => rootRoute, id: "one-machine", component: WaitingForServer });
const machineSettingsLayout = createRoute({ getParentRoute: () => settingsLayout, id: "machine-settings-layout", component: WaitingForServer });
const machineSettings = createRoute({ getParentRoute: () => settingsRoute, id: "machine-settings", component: WaitingForServer });

const routeTree = rootRoute.addChildren([
  // What needs the owner opens the app.
  everyMachine.addChildren([
    createRoute({ getParentRoute: () => everyMachine, path: "/", component: NeedsYouPage }),
    createRoute({ getParentRoute: () => everyMachine, path: "/inbox/$itemId", component: NeedsYouPage }),
    createRoute({ getParentRoute: () => everyMachine, path: "/overview", component: OverviewPage }),
    createRoute({ getParentRoute: () => everyMachine, path: "/pulls", component: PullRequestsPage }),
    createRoute({ getParentRoute: () => everyMachine, path: "/pulls/$owner/$name/$number", component: PullRequestsPage }),
  ]),
  oneMachine.addChildren([
    createRoute({ getParentRoute: () => oneMachine, path: "/runs", component: RunsPage }),
    createRoute({ getParentRoute: () => oneMachine, path: "/runs/$jobId", component: RunPage }),
    createRoute({ getParentRoute: () => oneMachine, path: "/insights", component: ReviewInsightsPage }),
    createRoute({ getParentRoute: () => oneMachine, path: "/speed", component: SpeedPage }),
    createRoute({ getParentRoute: () => oneMachine, path: "/flaky", component: FlakyTestsPage }),
    createRoute({ getParentRoute: () => oneMachine, path: "/runners/setup", component: RunnerSetupPage }),
  ]),
  createRoute({ getParentRoute: () => rootRoute, path: "/runners", component: RunnersPage }),
  settingsLayout.addChildren([
    machineSettingsLayout.addChildren([
      createRoute({ getParentRoute: () => machineSettingsLayout, path: "/repos", component: RepositoriesPage }),
      createRoute({ getParentRoute: () => machineSettingsLayout, path: "/repos/$owner/$name", component: RepositoriesPage }),
      createRoute({ getParentRoute: () => machineSettingsLayout, path: "/memory", component: MemoryPage }),
    ]),
    settingsRoute.addChildren([
      machineSettings.addChildren([
        createRoute({ getParentRoute: () => machineSettings, path: "/providers", component: ProvidersSettings }),
        createRoute({ getParentRoute: () => machineSettings, path: "/github", component: GitHubSettings }),
        createRoute({ getParentRoute: () => machineSettings, path: "/access", component: AccessSettings }),
        createRoute({ getParentRoute: () => machineSettings, path: "/changes", component: ChangesSettings }),
        createRoute({ getParentRoute: () => machineSettings, path: "/monitors", component: MonitorsSettings }),
        createRoute({ getParentRoute: () => machineSettings, path: "/alerts", component: AlertsSettings }),
        createRoute({ getParentRoute: () => machineSettings, path: "/reviews", component: ReviewsSettings }),
      ]),
      // Its name before providers, so saved links still land on it.
      createRoute({ getParentRoute: () => settingsRoute, path: "/accounts", beforeLoad: () => { throw redirect({ to: "/settings/providers", search: true }); } }),
      createRoute({ getParentRoute: () => settingsRoute, path: "/connections", component: ConnectionsSettings }),
      createRoute({ getParentRoute: () => settingsRoute, path: "/notifications", component: NotificationsSettings }),
      createRoute({ getParentRoute: () => settingsRoute, path: "/appearance", component: AppearanceSettings }),
      createRoute({ getParentRoute: () => settingsRoute, path: "/about", component: AboutSettings }),
    ]),
  ]),
  // Earlier names, so saved links, and links in threads, still land somewhere.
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
