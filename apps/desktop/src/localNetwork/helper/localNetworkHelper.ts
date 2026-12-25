import { type Bounds, helperBounds, type SettingsPlace, type SettingsWindow } from "./settingsWindow.ts";

// The small window over System Settings, written after T3 Code's MacPermissionHelper with no drag
// and no polling: one at a time, shown for one page's Local Network wait and closed by it. It
// follows Settings, hides while Settings isn't in front or has no window on screen, and closes
// when Settings quits, when its close is pressed, or when Settings can't be found or followed.

// The window itself, from `helperWindow.ts`, or a stand-in.
export type HelperWindow = {
  readonly load: (html: string) => Promise<void>;
  // Null hides it.
  readonly place: (bounds: Bounds | null) => void;
  readonly destroy: () => void;
  readonly onClosed: (listener: () => void) => void;
};

// How long Settings has to appear once the helper is up.
const FIND_MS = 10_000;

export function localNetworkHelper({
  makeWindow,
  watch,
  page,
  area,
  findMs = FIND_MS,
}: {
  readonly makeWindow: (onClosePressed: () => void) => HelperWindow;
  readonly watch: (onChange: (window: SettingsWindow) => void, onUnavailable: () => void) => () => void;
  readonly page: () => string;
  // The work area of the screen Settings is on.
  readonly area: (settings: SettingsPlace) => Bounds;
  readonly findMs?: number;
}) {
  let current: { readonly owner: number; readonly window: HelperWindow; stop: () => void } | null = null;
  const close = () => {
    const open = current;
    current = null;
    open?.stop();
    open?.window.destroy();
  };
  return {
    // For the wait of the page with this ID, replacing any other.
    async show(owner: number) {
      close();
      const helper: { readonly owner: number; readonly window: HelperWindow; stop: () => void } = { owner, window: makeWindow(() => current === helper && close()), stop: () => {} };
      current = helper;
      helper.window.onClosed(() => {
        helper.stop();
        if (current === helper) current = null;
      });
      // A load that fails after a newer helper took this one's place is that one's business.
      const loaded = await helper.window.load(page()).then(
        () => true,
        () => false,
      );
      if (current !== helper) return;
      if (!loaded) return close();
      let found = false;
      const notFound = setTimeout(() => found || close(), findMs);
      const stopWatching = watch(
        (settings) => {
          if (current !== helper) return;
          if (settings === null) return found ? close() : helper.window.place(null);
          found = true;
          helper.window.place(settings !== "away" && settings.frontmost ? helperBounds(settings, area(settings)) : null);
        },
        close,
      );
      helper.stop = () => {
        clearTimeout(notFound);
        stopWatching();
      };
    },
    // Closes the helper if it's this page's.
    closeFor(owner: number) {
      if (current?.owner === owner) close();
    },
    close,
  };
}
