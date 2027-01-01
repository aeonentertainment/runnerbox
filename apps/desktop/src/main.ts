import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { userInfo } from "node:os";
import { extname, join, normalize, resolve, sep } from "node:path";
import { opensInBrowser, readSshRefusal, SavedEnvironment, SshRoute, UpdateChannel } from "@runnerbox/client-runtime";
import { OrgOwner } from "@runnerbox/contracts";
import { app, BrowserWindow, clipboard, type IpcMainInvokeEvent, ipcMain, protocol, safeStorage, session, shell } from "electron";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Schema from "effect/Schema";
import { createCatalog, type TokenCipher } from "./catalog.ts";
import { createConnect } from "./connect.ts";
import { isHttpsPage } from "./httpsPage.ts";
import { CHANNELS } from "./ipc/channels.ts";
import { handOff, relaunchArgs } from "./localNetwork/handOff.ts";
import { comesForward, frontmostApp } from "./localNetwork/comeForward.ts";
import { helperPage } from "./localNetwork/helper/helperPage.ts";
import { appIcon, isHelperWindow, listHasAdd, makeHelperWindow, workArea } from "./localNetwork/helper/helperWindow.ts";
import { localNetworkHelper } from "./localNetwork/helper/localNetworkHelper.ts";
import { watchSettingsWindow } from "./localNetwork/helper/settingsWindow.ts";
import { waitUntilReachable } from "./localNetwork/reachProbe.ts";
import { sshTarget } from "./localNetwork/sshTarget.ts";
import { localNetworkWaits } from "./localNetwork/waits.ts";
import { browse } from "./network/browser.ts";
import { shortLook } from "./network/shortLook.ts";
import { configHosts } from "./ssh/configHosts.ts";
import { renamedSearch } from "./ssh/renamedSearch.ts";
import { createTunnels } from "./ssh/tunnels.ts";
import { DesktopUpdates, layer as desktopUpdatesLayer } from "./updates/DesktopUpdates.ts";
import { layer as electronUpdaterLayer } from "./updates/electronUpdaterLive.ts";
import { pageSignals } from "./window/pageSignals.ts";
import { pageTasks } from "./window/pageTasks.ts";
import { isRecoverable, reloadSchedule } from "./window/rendererRecovery.ts";

// The desktop app is only a client: it serves the bundled web UI from disk and keeps saved
// environments. Every server it shows is reached over that server's own HTTP and WebSocket.

const SCHEME = "runnerbox";
const ORIGIN = `${SCHEME}://app`;
// Set by `pnpm dev:desktop` to load the UI from Vite instead of the built files.
const DEV_URL = process.env.RUNNERBOX_DESKTOP_DEV_URL;
// The built web client: inside the app when packaged (scripts/dist.ts puts it there), or the
// workspace's own build when run from a checkout.
const WEB_DIST = app.isPackaged ? join(__dirname, "web") : resolve(__dirname, "../../web/dist");
const MIME: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2" };

// A separate profile directory, for running the app without touching the usual one.
if (process.env.RUNNERBOX_DESKTOP_USER_DATA) app.setPath("userData", process.env.RUNNERBOX_DESKTOP_USER_DATA);

protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, supportFetchAPI: true } }]);

const cipher: TokenCipher = {
  // On Linux with no keyring, Electron falls back to a fixed key ("basic_text"), which is plaintext
  // in all but name, so that counts as unavailable.
  available: () => safeStorage.isEncryptionAvailable() && !(process.platform === "linux" && safeStorage.getSelectedStorageBackend() === "basic_text"),
  encrypt: (text) => safeStorage.encryptString(text).toString("base64"),
  decrypt: (text) => safeStorage.decryptString(Buffer.from(text, "base64")),
};
const catalog = createCatalog(app.getPath("userData"), cipher);
// Sign-in opens the system browser, which holds the user's Clerk session, as do Slack's install
// screen and the relay's plans page; only https pages leave.
const connect = createConnect(app.getPath("userData"), cipher, (url) => {
  if (isHttpsPage(url)) void shell.openExternal(url);
});
const isRelayUrl = Schema.is(Schema.String.check(Schema.isPattern(/^https:\/\/[^\s/]+(\/.*)?$/)));
const decodeRelayUrl = (value: unknown) => {
  if (!isRelayUrl(value)) throw new Error("The relay address must start with https://.");
  return value;
};

const decodeEnvironment = Schema.decodeUnknownSync(SavedEnvironment);
const decodeId = Schema.decodeUnknownSync(Schema.String);
const decodeOwner = Schema.decodeUnknownSync(Schema.UndefinedOr(OrgOwner));
const decodeRoute = Schema.decodeUnknownSync(SshRoute);
const decodeProofRequest = Schema.decodeUnknownSync(Schema.Struct({ method: Schema.String, url: Schema.String }));
// The longest copy is a workflow patch or a chat message; a million characters is far past either.
const decodeClipboardText = Schema.decodeUnknownSync(Schema.String.check(Schema.isMaxLength(1_000_000)));
// The config ssh itself reads: it takes the home from the passwd entry, never `$HOME`, so the names
// listed are ones ssh resolves the same way. A run from a checkout may name a fixture config
// instead, so a hand test never shows the real one; a packaged app ignores that. Asked when the
// page asks, since with no passwd entry `userInfo` throws, which then means no names.
const sshConfigPath = () => (!app.isPackaged && process.env.RUNNERBOX_DESKTOP_SSH_CONFIG) || join(userInfo().homedir, ".ssh", "config");
// Each window's browse for machines on the network, while its first-run page is open. A run from a
// checkout may see only this machine's own registrations, so a hand test never browses a real network.
const browsing = pageTasks();
const browseLocalOnly = () => !app.isPackaged && process.env.RUNNERBOX_DESKTOP_BROWSE_LOCAL_ONLY === "1";
// An SSH route whose `.local` name stops resolving, as when its machine came back as `<name>-2.local`,
// is tried under the names announced now, each proving the key already known for the route's
// name. Main browses briefly for those itself, since the first-run page may not be open.
const tunnels = createTunnels(undefined, undefined, renamedSearch({ look: shortLook((onHosts) => browse(onHosts, { platform: process.platform, localOnly: browseLocalOnly() })) }));
// Each window's life, which stops the work main does for it.
const pageSignal = pageSignals();
// Code fetches under way, by page and the page's own number for each, for the page to cancel. A
// cancel for one that has ended, or never started, finds nothing.
const fetching = new Map<string, AbortController>();
const decodeFetchId = Schema.decodeUnknownSync(Schema.Int);
// The window floated over System Settings while a page's wait runs. It's a guide and nothing
// more: when it can't show, the pane is still open and the wait still runs.
const helper = localNetworkHelper({ makeWindow: makeHelperWindow, watch: watchSettingsWindow, page: () => helperPage(appIcon(), listHasAdd()), area: workArea });
// Each window's wait for the machine macOS kept its ssh from, once the page has opened Local Network settings.
const waits = localNetworkWaits({
  resolve: (route) => sshTarget(route),
  probe: (target, onEnd) => waitUntilReachable(target, onEnd),
  helper: { show: (owner) => helper.show(owner).catch(() => helper.closeFor(owner)), closeFor: helper.closeFor },
});
// System Settings at Privacy & Security, Local Network: the one pane the app opens.
const LOCAL_NETWORK_SETTINGS = "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_LocalNetwork";
const handedOff = handOff(process.argv);
const decodeWaitId = Schema.decodeUnknownSync(Schema.Int);
// ssh answering `No route to host` on macOS leaves its machine for that page's wait.
const keepingOff = <T>(event: IpcMainInvokeEvent, route: SshRoute, attempt: () => Promise<T>) =>
  attempt().catch(async (error: unknown) => {
    if (process.platform === "darwin" && error instanceof Error && readSshRefusal(error.message)?.kind === "local_network") await waits.keptOff(event.sender, route);
    throw error;
  });

// Why this build never updates itself, or null when it has a feed to check. A release build
// carries `app-update.yml`, naming its feed; one from a checkout, or an unsigned macOS build, has none.
function updatesDisabledReason() {
  if (!app.isPackaged || DEV_URL) return "This build runs from a checkout, so it doesn't update itself.";
  if (process.env.RUNNERBOX_DISABLE_UPDATES) return "RUNNERBOX_DISABLE_UPDATES turns updates off for this app.";
  if (process.platform === "linux" && !process.env.APPIMAGE) return "Only the AppImage updates itself.";
  if (!existsSync(join(process.resourcesPath, "app-update.yml"))) return "This build has no update feed: it's unsigned, or wasn't built by a release.";
  return null;
}
const decodeChannel = Schema.decodeUnknownSync(UpdateChannel);
const updates = ManagedRuntime.make(
  desktopUpdatesLayer({
    version: app.getVersion(),
    userData: app.getPath("userData"),
    disabledReason: updatesDisabledReason(),
    broadcast: (state) => {
      for (const window of BrowserWindow.getAllWindows()) window.webContents.send(CHANNELS.updatesState, state);
    },
    now: () => new Date(),
  }).pipe(Layer.provide(electronUpdaterLayer)),
);
const withUpdates = <A>(use: (service: DesktopUpdates["Service"]) => Effect.Effect<A>) => updates.runPromise(Effect.flatMap(DesktopUpdates, use));

const isAppPage = (url: string) => url.startsWith(`${ORIGIN}/`) || Boolean(DEV_URL && url.startsWith(DEV_URL));

// Only the app's own page may call main; anything else that loads in a window gets nothing.
const fromApp = (event: IpcMainInvokeEvent) => {
  if (!isAppPage(event.senderFrame?.url ?? "")) throw new Error("IPC from an unknown page");
};

// The one permission granted: notifications, to the app's own page, which only asks once the owner
// turns them on in Settings. Camera, microphone, location and the rest are always refused.
const permitted = (permission: string, url: string) => permission === "notifications" && isAppPage(url);

function registerIpc() {
  ipcMain.handle(CHANNELS.catalogList, (event) => {
    fromApp(event);
    return catalog.list();
  });
  ipcMain.handle(CHANNELS.catalogSave, (event, environment: unknown) => {
    fromApp(event);
    return catalog.save(decodeEnvironment(environment));
  });
  ipcMain.handle(CHANNELS.catalogRemove, (event, environmentId: unknown) => {
    fromApp(event);
    return catalog.remove(decodeId(environmentId));
  });
  ipcMain.handle(CHANNELS.catalogCanSaveTokens, (event) => {
    fromApp(event);
    return cipher.available();
  });
  ipcMain.handle(CHANNELS.catalogProblem, (event) => {
    fromApp(event);
    return catalog.problem();
  });
  ipcMain.handle(CHANNELS.catalogSetAside, (event) => {
    fromApp(event);
    return catalog.setAside();
  });
  ipcMain.handle(CHANNELS.connectStatus, (event) => {
    fromApp(event);
    return connect.status();
  });
  ipcMain.handle(CHANNELS.connectSignIn, (event, relayUrl: unknown) => {
    fromApp(event);
    return connect.signIn(decodeRelayUrl(relayUrl));
  });
  ipcMain.handle(CHANNELS.connectSignOut, (event) => {
    fromApp(event);
    return connect.signOut();
  });
  ipcMain.handle(CHANNELS.connectAlertDestinations, (event) => {
    fromApp(event);
    return connect.alertDestinations();
  });
  ipcMain.handle(CHANNELS.connectSlack, (event) => {
    fromApp(event);
    return connect.connectSlack();
  });
  ipcMain.handle(CHANNELS.connectDisconnectSlack, (event) => {
    fromApp(event);
    return connect.disconnectSlack();
  });
  ipcMain.handle(CHANNELS.connectEnvironments, (event) => {
    fromApp(event);
    return connect.environments();
  });
  ipcMain.handle(CHANNELS.connectOwners, (event) => {
    fromApp(event);
    return connect.owners();
  });
  ipcMain.handle(CHANNELS.connectLinkUsage, (event, owner: unknown) => {
    fromApp(event);
    return connect.linkUsage(decodeOwner(owner));
  });
  ipcMain.handle(CHANNELS.connectPlansUrl, (event) => {
    fromApp(event);
    return connect.plansUrl();
  });
  ipcMain.handle(CHANNELS.connectOpenPlans, (event) => {
    fromApp(event);
    return connect.openPlans();
  });
  ipcMain.handle(CHANNELS.connectRequestCredential, (event, environmentId: unknown, thumbprint: unknown, owner: unknown) => {
    fromApp(event);
    return connect.requestCredential(decodeId(environmentId), decodeId(thumbprint), decodeOwner(owner));
  });
  ipcMain.handle(CHANNELS.connectCreateProofKey, (event) => {
    fromApp(event);
    return connect.createProofKey();
  });
  ipcMain.handle(CHANNELS.connectProve, (event, keyId: unknown, request: unknown) => {
    fromApp(event);
    return connect.prove(decodeId(keyId), decodeProofRequest(request));
  });
  ipcMain.handle(CHANNELS.updatesGetState, (event) => {
    fromApp(event);
    return withUpdates((service) => service.state);
  });
  ipcMain.handle(CHANNELS.updatesSetChannel, (event, channel: unknown) => {
    fromApp(event);
    const picked = decodeChannel(channel);
    return withUpdates((service) => service.setChannel(picked));
  });
  ipcMain.handle(CHANNELS.updatesCheck, (event) => {
    fromApp(event);
    return withUpdates((service) => service.check);
  });
  ipcMain.handle(CHANNELS.updatesInstall, (event) => {
    fromApp(event);
    return withUpdates((service) => service.install);
  });
  ipcMain.handle(CHANNELS.sshOpenTunnel, (event, route: unknown) => {
    fromApp(event);
    const decoded = decodeRoute(route);
    return keepingOff(event, decoded, () => tunnels.open(decoded, pageSignal(event.sender)));
  });
  ipcMain.handle(CHANNELS.sshCloseTunnel, (event, route: unknown) => {
    fromApp(event);
    tunnels.close(decodeRoute(route));
  });
  // A fetch stops when the page cancels it or goes, with any search it started.
  ipcMain.handle(CHANNELS.sshFetchPairingCode, async (event, route: unknown, id: unknown) => {
    fromApp(event);
    const decoded = decodeRoute(route);
    const key = id === undefined ? null : `${event.sender.id}:${decodeFetchId(id)}`;
    const cancel = new AbortController();
    if (key !== null) fetching.set(key, cancel);
    try {
      return await keepingOff(event, decoded, () => tunnels.fetchPairingCode(decoded, AbortSignal.any([pageSignal(event.sender), cancel.signal])));
    } finally {
      if (key !== null) fetching.delete(key);
    }
  });
  ipcMain.handle(CHANNELS.sshCancelFetch, (event, id: unknown) => {
    fromApp(event);
    fetching.get(`${event.sender.id}:${decodeFetchId(id)}`)?.abort();
  });
  // The names on the user's ssh config's Host lines and nothing else from it, read only when the
  // first-run page asks. No config is no names.
  ipcMain.handle(CHANNELS.sshConfigHosts, async (event) => {
    fromApp(event);
    const config = await Promise.resolve()
      .then(() => readFile(sshConfigPath(), "utf8"))
      .catch(() => "");
    return configHosts(config);
  });
  // Starts browsing for the window that asked, replacing its last browse, until `pageTasks` stops
  // it. What's sent is host names that passed `hostFor`.
  ipcMain.handle(CHANNELS.networkBrowseStart, (event) => {
    fromApp(event);
    const contents = event.sender;
    browsing.start(contents, () => browse((hosts) => void (contents.isDestroyed() || contents.send(CHANNELS.networkHosts, hosts)), { platform: process.platform, localOnly: browseLocalOnly() }));
  });
  ipcMain.handle(CHANNELS.networkBrowseStop, (event) => {
    fromApp(event);
    browsing.stop(event.sender.id);
  });
  // Write only: no channel reads the clipboard, so the page can't see what else was copied.
  ipcMain.handle(CHANNELS.clipboardWrite, (event, text: unknown) => {
    fromApp(event);
    clipboard.writeText(decodeClipboardText(text));
  });
  if (process.platform === "darwin") registerLocalNetworkIpc();
}

// What the page may ask of macOS's Local Network privacy: that one pane opened, a wait for the
// machine its own ssh couldn't reach, and a relaunch that hands the typed host to the next launch.
function registerLocalNetworkIpc() {
  // Rejects, for the page to say so, when System Settings can't be opened.
  ipcMain.handle(CHANNELS.localNetworkOpenSettings, async (event) => {
    fromApp(event);
    await shell.openExternal(LOCAL_NETWORK_SETTINGS);
    waits.pressed(event.sender.id);
  });
  ipcMain.handle(CHANNELS.localNetworkCanWait, (event) => {
    fromApp(event);
    return waits.canWait(event.sender.id);
  });
  // Replaces the window's last wait. Once the machine answers, the window comes to the front if
  // `comesForward` allows, or the Dock icon bounces once, before the page connects again.
  ipcMain.handle(CHANNELS.localNetworkWaitStart, (event, id: unknown) => {
    fromApp(event);
    const waitId = decodeWaitId(id);
    const contents = event.sender;
    return waits.start(contents, async (reached) => {
      if (reached && !contents.isDestroyed()) {
        const forward = await comesForward({ appInFront: BrowserWindow.getFocusedWindow() !== null, sincePressMs: waits.sincePressMs(contents.id), frontmost: frontmostApp });
        if (forward) bringToFront(BrowserWindow.fromWebContents(contents));
        else app.dock?.bounce("informational");
      }
      if (!contents.isDestroyed()) contents.send(CHANNELS.localNetworkWaitEnded, waitId, reached);
    });
  });
  ipcMain.handle(CHANNELS.localNetworkWaitStop, (event) => {
    fromApp(event);
    waits.stop(event.sender.id);
  });
  ipcMain.handle(CHANNELS.localNetworkRelaunch, (event, host: unknown) => {
    fromApp(event);
    const args = relaunchArgs(process.argv.slice(1), decodeId(host));
    if (args === null) throw new Error(`Not an SSH host: ${String(host)}`);
    app.relaunch({ args });
    app.quit();
  });
  ipcMain.handle(CHANNELS.localNetworkTakeHandOff, (event) => {
    fromApp(event);
    return handedOff.take();
  });
}

// Serves the built UI, refusing any path that escapes its directory.
function serveBundledUi() {
  protocol.handle(SCHEME, async (request) => {
    const { pathname } = new URL(request.url);
    const file = normalize(join(WEB_DIST, pathname === "/" ? "index.html" : decodeURIComponent(pathname)));
    if (!file.startsWith(WEB_DIST + sep)) return new Response("Not found", { status: 404 });
    try {
      return new Response(await readFile(file), { headers: { "content-type": MIME[extname(file)] ?? "application/octet-stream" } });
    } catch {
      return new Response("Not found", { status: 404 });
    }
  });
}

function createWindow() {
  const window = new BrowserWindow({
    width: 1320,
    height: 840,
    minWidth: 900,
    minHeight: 560,
    title: "runnerbox",
    backgroundColor: "#141414",
    webPreferences: { preload: join(__dirname, "preload.cjs"), sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  // The UI never navigates away or opens windows; a link that tries is refused, except a GitHub
  // page opened in a new window, which goes to the system browser.
  window.webContents.on("will-navigate", (event, url) => {
    if (!url.startsWith(ORIGIN) && !(DEV_URL && url.startsWith(DEV_URL))) event.preventDefault();
  });
  // A link to a GitHub page, such as a run to rerun, opens in the system browser instead.
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (opensInBrowser(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  const url = DEV_URL ?? `${ORIGIN}/index.html`;
  // A crashed page reloads instead of leaving the window blank.
  const nextReload = reloadSchedule();
  window.webContents.on("render-process-gone", (_event, { reason, exitCode }) => {
    if (!isRecoverable(reason)) return;
    const reloadInMs = nextReload(Date.now());
    console.warn(`The page's renderer is gone (${reason}, exit code ${exitCode}). Reloading in ${reloadInMs} ms.`);
    setTimeout(() => {
      if (!window.isDestroyed()) void window.loadURL(url);
    }, reloadInMs);
  });
  void window.loadURL(url);
}

function bringToFront(window: BrowserWindow | null) {
  if (window === null || window.isDestroyed()) return;
  if (window.isMinimized()) window.restore();
  window.show();
  if (process.platform === "darwin") app.focus({ steal: true });
  window.focus();
}

// A second launch focuses this app's window instead of starting another copy, which would open
// its own tunnels and run its own update checks.
function focusWindow() {
  const window = BrowserWindow.getAllWindows().find((each) => !isHelperWindow(each));
  if (!window) return createWindow();
  bringToFront(window);
}

if (!app.requestSingleInstanceLock()) app.quit();
else app.on("second-instance", () => app.isReady() && focusWindow());

app.whenReady().then(() => {
  if (!app.hasSingleInstanceLock()) return;
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback, details) => callback(permitted(permission, details.requestingUrl)));
  session.defaultSession.setPermissionCheckHandler((_webContents, permission, requestingOrigin) => permitted(permission, `${requestingOrigin}/`));
  serveBundledUi();
  registerIpc();
  createWindow();
  // Starts the schedule of checks.
  void withUpdates((service) => service.state);
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

// Forwards die with the app; the servers they reach keep running.
app.on("will-quit", () => {
  tunnels.closeAll();
  browsing.stopAll();
  waits.stopAll();
  helper.close();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
