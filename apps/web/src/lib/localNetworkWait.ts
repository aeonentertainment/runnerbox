import type { ClientPlatform } from "@runnerbox/client-runtime";

// Where the Local Network screen is. `waits` once main says it has a machine to wait for (none
// through a jump host or proxy). `phase`: the button; System Settings wouldn't open; waiting for
// the machine after the press; or still waiting once the person came back a while ago.
export type LocalNetworkWaitState = { readonly waits: boolean; readonly phase: "blocked" | "unopened" | "waiting" | "reopen" };

type Bridge = Pick<NonNullable<ClientPlatform["localNetwork"]>, "openSettings" | "canWait" | "waitForMachine">;

// How long after the person comes back the screen keeps waiting before it offers a relaunch.
const GRACE_MS = 5_000;

// The wait behind one Local Network failure. Pressing opens the pane, then, where main can, waits
// for the machine; the first answer runs `retry` once and ends the wait for good, so a pairing is
// never tried again by itself. A wait that gives up leaves the button.
export function localNetworkWait({ bridge, retry, onChange, graceMs = GRACE_MS }: { readonly bridge: Bridge; readonly retry: () => void; readonly onChange: (state: LocalNetworkWaitState) => void; readonly graceMs?: number }) {
  let state: LocalNetworkWaitState = { waits: false, phase: "blocked" };
  let stopProbe: (() => void) | null = null;
  let grace: ReturnType<typeof setTimeout> | undefined;
  let opening = false;
  let done = false;
  const set = (next: Partial<LocalNetworkWaitState>) => {
    if (done) return;
    state = { ...state, ...next };
    onChange(state);
  };
  const quiet = () => {
    stopProbe?.();
    stopProbe = null;
    clearTimeout(grace);
    grace = undefined;
  };
  const waiting = () => state.phase === "waiting" || state.phase === "reopen";
  void bridge.canWait().then(
    (waits) => set({ waits }),
    () => undefined,
  );
  const wait = () => {
    set({ phase: "waiting" });
    stopProbe = bridge.waitForMachine((reached) => {
      stopProbe = null;
      if (done || !waiting()) return;
      quiet();
      set({ phase: "blocked" });
      if (!reached) return;
      done = true;
      retry();
    });
  };
  return {
    state: () => state,
    press() {
      if (done || opening) return;
      opening = true;
      bridge.openSettings().then(
        () => {
          opening = false;
          if (!done && state.waits && !waiting()) wait();
        },
        () => {
          opening = false;
          if (!waiting()) set({ phase: "unopened" });
        },
      );
    },
    // The window has focus again.
    cameBack() {
      if (done || state.phase !== "waiting" || grace !== undefined) return;
      grace = setTimeout(() => {
        grace = undefined;
        if (state.phase === "waiting") set({ phase: "reopen" });
      }, graceMs);
    },
    // Escape: back to the button, with nothing running.
    cancel() {
      if (!waiting()) return;
      quiet();
      set({ phase: "blocked" });
    },
    // The failure is gone (the field changed, or the screen left): nothing more, ever.
    end() {
      quiet();
      done = true;
    },
  };
}

export type LocalNetworkWait = ReturnType<typeof localNetworkWait>;
