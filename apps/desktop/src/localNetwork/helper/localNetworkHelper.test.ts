import assert from "node:assert/strict";
import { test } from "node:test";
import { type HelperWindow, localNetworkHelper } from "./localNetworkHelper.ts";
import type { SettingsWindow } from "./settingsWindow.ts";

// Stand-in windows whose loads finish when told, and a stand-in watcher.
function standIn() {
  const windows: Array<{ destroyed: boolean; placed: unknown[]; finish: (ok: boolean) => void; pressClose: () => void }> = [];
  let send: ((window: SettingsWindow) => void) | null = null;
  const helper = localNetworkHelper({
    makeWindow: (onClosePressed): HelperWindow => {
      let finish: (ok: boolean) => void = () => undefined;
      const one = { destroyed: false, placed: [] as unknown[], finish: (ok: boolean) => finish(ok), pressClose: onClosePressed };
      windows.push(one);
      return {
        load: () => new Promise<void>((resolve, reject) => (finish = (ok) => (ok ? resolve() : reject(new Error("load"))))),
        place: (bounds) => void one.placed.push(bounds),
        destroy: () => void (one.destroyed = true),
        onClosed: () => undefined,
      };
    },
    watch: (onChange) => ((send = onChange), () => (send = null)),
    page: () => "<p>page</p>",
    area: () => ({ x: 0, y: 0, width: 1440, height: 900 }),
  });
  return { helper, windows, settings: (window: SettingsWindow) => send?.(window) };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const place = { x: 100, y: 50, width: 816, height: 600, frontmost: true };

test("a fast second press keeps its helper when the first one's load then fails", async () => {
  const { helper, windows, settings } = standIn();
  void helper.show(1);
  void helper.show(1);
  windows[0]?.finish(false);
  windows[1]?.finish(true);
  await settle();
  assert.deepEqual(windows.map((each) => each.destroyed), [true, false]);
  settings(place);
  assert.equal(windows[1]?.placed.length, 1);
});

test("it hides while Settings is away or behind, closes when Settings quits, and only its own page closes it", async () => {
  const { helper, windows, settings } = standIn();
  void helper.show(1);
  windows[0]?.finish(true);
  await settle();
  settings(place);
  settings("away");
  settings({ ...place, frontmost: false });
  assert.deepEqual(windows[0]?.placed.map((bounds) => bounds !== null), [true, false, false]);
  helper.closeFor(2);
  assert.equal(windows[0]?.destroyed, false);
  settings(null);
  assert.equal(windows[0]?.destroyed, true);

  void helper.show(1);
  windows[1]?.finish(true);
  await settle();
  windows[1]?.pressClose();
  assert.equal(windows[1]?.destroyed, true);
});
