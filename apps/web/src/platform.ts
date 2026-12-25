import type { ClientPlatform } from "@runnerbox/client-runtime";
import { THIS_MACHINE } from "./lib/thisMachine.ts";
import { choosePlatform } from "./platform/choosePlatform.ts";

declare global {
  interface Window {
    // Set by the desktop app's preload. Absent in a plain browser.
    readonly runnerbox?: ClientPlatform;
  }
}

// Chosen once, before any module that reads the platform runs. Asking for JSON keeps Vite's dev
// server from answering a missing file with the app's own page. Tests under plain Node import this
// with a bridge and no Vite env, hence `?.`.
export const platformChoice = await choosePlatform(
  window.runnerbox,
  () => fetch(`${import.meta.env.BASE_URL}config.json`, { headers: { accept: "application/json" }, cache: "no-store", redirect: "error" }),
  import.meta.env?.DEV === true,
  // Tests under plain Node give a window without a location.
  window.location?.origin,
);
export const { kind: platformKind, platform } = platformChoice;
// The server on this machine the first-run page looks for and pairs a code alone with: the one
// that served this page, or else where `serve` listens unless told otherwise.
export const thisMachine = platformChoice.servedFrom ?? THIS_MACHINE;
