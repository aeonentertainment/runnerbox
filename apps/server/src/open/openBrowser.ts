import { spawn } from "node:child_process";

// Opens `url` in the default browser: what $BROWSER names, else macOS's `open`, else `xdg-open`
// where Linux has a display. Resolves false when there's no browser to open, or it wouldn't start,
// so the caller prints the link instead. The command gets the URL as its one argument, never
// through a shell.
export function openBrowser(url: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): Promise<boolean> {
  const command = env.BROWSER || (platform === "darwin" ? "open" : platform === "linux" && (env.DISPLAY || env.WAYLAND_DISPLAY) ? "xdg-open" : null);
  if (command === null) return Promise.resolve(false);
  return new Promise((resolve) => {
    const child = spawn(command, [url], { stdio: "ignore", detached: true });
    child.once("error", () => resolve(false));
    child.once("spawn", () => {
      child.unref();
      resolve(true);
    });
  });
}
