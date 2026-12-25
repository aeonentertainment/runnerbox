import { spawn } from "node:child_process";

// When a machine answers, the app takes the keyboard only if the person is looking at runnerbox
// or System Settings, or pressed the button moments ago. Otherwise it connects quietly.
const RECENT_MS = 30_000;
export const SETTINGS_APP = "com.apple.systempreferences";

export async function comesForward({ appInFront, sincePressMs, frontmost }: { readonly appInFront: boolean; readonly sincePressMs: number; readonly frontmost: () => Promise<string | null> }) {
  return appInFront || sincePressMs < RECENT_MS || (await frontmost()) === SETTINGS_APP;
}

// The bundle ID of the app in front, from a one-off JXA, which asks no permission. Null when it can't say.
export const frontmostApp = () =>
  new Promise<string | null>((resolve) => {
    const child = spawn("/usr/bin/osascript", ["-l", "JavaScript", "-"], { stdio: ["pipe", "pipe", "ignore"], timeout: 2_000 });
    let out = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => (out += chunk));
    child.stdin.on("error", () => undefined);
    child.stdin.end('ObjC.import("AppKit"); const app = $.NSWorkspace.sharedWorkspace.frontmostApplication; app.isNil() ? "" : app.bundleIdentifier.js');
    child.once("error", () => resolve(null));
    child.once("close", () => resolve(/^[\w.-]+$/.test(out.trim()) ? out.trim() : null));
  });
