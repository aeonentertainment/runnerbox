import type { ClientPlatform } from "@runnerbox/client-runtime";

// Where the Local Network screen is: showing the button, or waiting, after it was pressed, for the
// machine to answer. `reopen` once the person came back and it still hadn't, a while later.
export type LocalNetworkWaitState = { readonly kind: "blocked" } | { readonly kind: "waiting"; readonly reopen: boolean };

type Bridge = Pick<NonNullable<ClientPlatform["localNetwork"]>, "openSettings" | "waitForHost">;

// How long after the person comes back the screen keeps waiting before it offers a relaunch.
const GRACE_MS = 5_000;

// The wait behind one Local Network failure, for ssh's `host` and `port`. Pressing the button opens
// the pane and waits for main's probe; the first answer runs `retry` once and ends the wait for
// good, so a pairing is never tried again by itself. A probe that gives up leaves the button.
export function localNetworkWait({
  bridge,
  host,
  port,
  retry,
  onChange,
  graceMs = GRACE_MS,
}: {
  readonly bridge: Bridge;
  readonly host: string;
  readonly port: number | null;
  readonly retry: () => void;
  readonly onChange: (state: LocalNetworkWaitState) => void;
  readonly graceMs?: number;
}) {
  let state: LocalNetworkWaitState = { kind: "blocked" };
  let stopProbe: (() => void) | null = null;
  let grace: ReturnType<typeof setTimeout> | undefined;
  let done = false;
  const set = (next: LocalNetworkWaitState) => {
    state = next;
    onChange(next);
  };
  const quiet = () => {
    stopProbe?.();
    stopProbe = null;
    clearTimeout(grace);
    grace = undefined;
  };
  return {
    state: () => state,
    press() {
      if (done) return;
      void bridge.openSettings().catch(() => undefined);
      if (state.kind === "waiting") return;
      set({ kind: "waiting", reopen: false });
      stopProbe = bridge.waitForHost(host, port, (reached) => {
        stopProbe = null;
        if (done || state.kind !== "waiting") return;
        quiet();
        if (!reached) return set({ kind: "blocked" });
        done = true;
        set({ kind: "blocked" });
        retry();
      });
    },
    // The window has focus again.
    cameBack() {
      if (done || state.kind !== "waiting" || state.reopen || grace !== undefined) return;
      grace = setTimeout(() => {
        grace = undefined;
        if (!done && state.kind === "waiting") set({ kind: "waiting", reopen: true });
      }, graceMs);
    },
    // Escape: back to the button, with nothing running.
    cancel() {
      if (state.kind !== "waiting") return;
      quiet();
      set({ kind: "blocked" });
    },
    // The failure is gone (the field changed, or the screen left): nothing more, ever.
    end() {
      done = true;
      quiet();
    },
  };
}

export type LocalNetworkWait = ReturnType<typeof localNetworkWait>;
