import { type ChildProcessByStdio, spawn } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { SETTINGS_WINDOW_SCRIPT } from "./settingsWindowScript.ts";

// Follows System Settings' window with one long-lived `osascript`, written after T3 Code's
// MacSettingsWindow. Only that window's place and whether it's in front are read: null when
// Settings isn't running, "away" while it has no window on screen.
const Place = Schema.Struct({ x: Schema.Finite, y: Schema.Finite, width: Schema.Finite, height: Schema.Finite, frontmost: Schema.Boolean });
const SettingsWindow = Schema.Union([Schema.Null, Schema.Literal("away"), Place]);
export type SettingsWindow = typeof SettingsWindow.Type;
export type SettingsPlace = typeof Place.Type;
const decodeLine = Schema.decodeUnknownOption(Schema.fromJsonString(SettingsWindow));

export type Bounds = { readonly x: number; readonly y: number; readonly width: number; readonly height: number };

// System Settings' sidebar, which the helper stays clear of, and the helper's own size.
const SIDEBAR = 216;
const INSET = 16;
const GAP = 8;
export const HELPER_SIZE = { width: 300, height: 56 };

// Where the helper sits: centred under the pane, just below the window where `area` (the screen's
// work area) has room, so it covers none of the list or its + and -, else inside its bottom edge.
// Null when the pane is too narrow to hold it.
export function helperBounds(settings: SettingsPlace, area: Bounds): Bounds | null {
  const pane = settings.width - SIDEBAR;
  if (pane - INSET * 2 < HELPER_SIZE.width) return null;
  const below = settings.y + settings.height + GAP;
  const fits = below + HELPER_SIZE.height <= area.y + area.height;
  return {
    x: Math.round(settings.x + SIDEBAR + (pane - HELPER_SIZE.width) / 2),
    y: Math.round(fits ? below : settings.y + settings.height - HELPER_SIZE.height - INSET),
    ...HELPER_SIZE,
  };
}

export type SpawnJxa = () => ChildProcessByStdio<Writable, Readable, null>;
// The script goes over stdin, not `-e`, so it never shows in the process list's arguments.
const spawnJxa: SpawnJxa = () => spawn("/usr/bin/osascript", ["-l", "JavaScript", "-"], { stdio: ["pipe", "pipe", "ignore"] });

// Calls `onChange` with each place the window moves to, null while there's none, and `onUnavailable`
// when it can't be followed: a line that isn't one, or `osascript` failing or ending. The returned
// stop kills `osascript`.
export function watchSettingsWindow(onChange: (window: SettingsWindow) => void, onUnavailable: () => void, run: SpawnJxa = spawnJxa): () => void {
  const child = run();
  let stopped = false;
  let pending = "";
  // A write error means it already exited, which `exit` says.
  child.stdin.on("error", () => undefined);
  child.stdin.end(SETTINGS_WINDOW_SCRIPT);
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    pending += chunk;
    for (let end = pending.indexOf("\n"); end !== -1 && !stopped; end = pending.indexOf("\n")) {
      const line = pending.slice(0, end);
      pending = pending.slice(end + 1);
      Option.match(decodeLine(line), { onSome: onChange, onNone: onUnavailable });
    }
  });
  const ended = () => void (stopped || onUnavailable());
  child.once("error", ended);
  child.once("exit", ended);
  return () => {
    stopped = true;
    child.kill();
  };
}
