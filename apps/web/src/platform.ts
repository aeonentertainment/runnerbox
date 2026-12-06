import type { ClientPlatform } from "@runnerbox/client-runtime";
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
);
export const { kind: platformKind, platform } = platformChoice;
