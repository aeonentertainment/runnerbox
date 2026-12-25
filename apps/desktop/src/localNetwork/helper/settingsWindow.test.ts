import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { test } from "node:test";
import { helperBounds, type SettingsWindow, watchSettingsWindow } from "./settingsWindow.ts";

test("the helper sits centred under the pane, below System Settings where the screen has room, else inside its bottom", () => {
  const area = { x: 0, y: 25, width: 1440, height: 875 };
  const settings = { x: 100, y: 50, width: 816, height: 600, frontmost: true };
  assert.deepEqual(helperBounds(settings, area), { x: 466, y: 658, width: 300, height: 56 });
  assert.deepEqual(helperBounds({ ...settings, height: 820 }, area), { x: 466, y: 798, width: 300, height: 56 });
  assert.equal(helperBounds({ ...settings, width: 520 }, area), null);
});

// A stand-in for osascript: prints these lines, then waits to be killed.
const standIn = (lines: ReadonlyArray<string>) => {
  const script = `process.stdin.resume(); process.stdout.write(${JSON.stringify(lines.join(""))}); setInterval(() => {}, 1000);`;
  const child = spawn(process.execPath, ["-e", script], { stdio: ["pipe", "pipe", "ignore"] });
  return { child, run: () => child };
};

const until = async (check: () => boolean) => {
  for (let tries = 0; tries < 100 && !check(); tries++) await new Promise((resolve) => setTimeout(resolve, 20));
};

test("each line is a place or none, anything else can't be followed, and stopping kills osascript", async () => {
  const fake = standIn(['{"x":1,"y":2,"width', '":800,"height":600,"frontmost":true}\n"away"\nnull\n', "not json\n"]);
  const seen: SettingsWindow[] = [];
  let unavailable = 0;
  const stop = watchSettingsWindow((window) => seen.push(window), () => unavailable++, fake.run);
  await until(() => unavailable > 0);
  assert.deepEqual(seen, [{ x: 1, y: 2, width: 800, height: 600, frontmost: true }, "away", null]);
  assert.equal(unavailable, 1);
  stop();
  await until(() => fake.child.exitCode !== null || fake.child.signalCode !== null);
  assert.equal(fake.child.signalCode, "SIGTERM");
  // Ending once stopped says nothing more.
  assert.equal(unavailable, 1);
});
