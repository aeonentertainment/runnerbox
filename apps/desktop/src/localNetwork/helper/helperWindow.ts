import { existsSync } from "node:fs";
import { join } from "node:path";
import { app, BrowserWindow, nativeImage, screen } from "electron";
import { HELPER_CLOSE_URL } from "./helperPage.ts";
import type { HelperWindow } from "./localNetworkHelper.ts";
import { HELPER_SIZE } from "./settingsWindow.ts";

// The helper's Electron window: frameless, unmovable, never focused, so a click leaves System
// Settings in front, and locked down: sandboxed, no Node, no preload, JavaScript off, no navigation.
const helpers = new WeakSet<BrowserWindow>();
export const isHelperWindow = (window: BrowserWindow) => helpers.has(window);

export function makeHelperWindow(onClosePressed: () => void): HelperWindow {
  const window = new BrowserWindow({
    ...HELPER_SIZE,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    hasShadow: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    focusable: false,
    // A window that isn't focused takes the first click as a press, so the close mark works.
    acceptFirstMouse: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    title: "runnerbox",
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false, spellcheck: false },
  });
  helpers.add(window);
  window.webContents.on("will-navigate", (event, url) => {
    event.preventDefault();
    if (url === HELPER_CLOSE_URL) onClosePressed();
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  return {
    load: (html) => window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`),
    place(bounds) {
      if (window.isDestroyed()) return;
      if (bounds === null) return window.hide();
      window.setBounds(bounds, false);
      if (!window.isVisible()) window.showInactive();
    },
    destroy: () => void (window.isDestroyed() || window.destroy()),
    onClosed: (listener) => void window.once("closed", listener),
  };
}

export const workArea = (place: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }) => screen.getDisplayMatching(place).workArea;

// The packaged app's own icon, as a PNG data URL, or null when it has none of its own.
export function appIcon() {
  if (!app.isPackaged) return null;
  const path = join(process.resourcesPath, "icon.icns");
  if (!existsSync(path)) return null;
  const image = nativeImage.createFromPath(path);
  return image.isEmpty() ? null : image.resize({ width: 48, height: 48 }).toDataURL();
}

// macOS 27.2 gave the Local Network list its + and - buttons (TN3179).
export const listHasAdd = () => {
  const [major = 0, minor = 0] = process.getSystemVersion().split(".").map(Number);
  return major > 27 || (major === 27 && minor >= 2);
};
