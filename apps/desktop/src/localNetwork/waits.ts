import type { SshRoute } from "@runnerbox/client-runtime";
import { type Page, pageTasks } from "../window/pageTasks.ts";
import type { ProbeTarget } from "./reachProbe.ts";

// Main's Local Network waits, one per page, each only for the machine that page's own ssh was just
// kept from, where ssh's config sends it. The page never names a host or port. `helper` floats over
// System Settings only while the page's wait runs.
export function localNetworkWaits({
  resolve,
  probe,
  helper,
}: {
  readonly resolve: (route: SshRoute) => Promise<ProbeTarget | null>;
  readonly probe: (target: ProbeTarget, onEnd: (reached: boolean) => void) => () => void;
  readonly helper?: { readonly show: (owner: number) => unknown; readonly closeFor: (owner: number) => void };
}) {
  const tasks = pageTasks();
  // Each page's last machine kept off the network, null when ssh goes through a jump host or proxy.
  const kept = new Map<number, ProbeTarget | null>();
  const pressed = new Map<number, number>();
  return {
    // `page`'s ssh over `route` just answered `No route to host`.
    async keptOff(page: Page, route: SshRoute) {
      const target = await resolve(route);
      if (!kept.has(page.id)) {
        page.once("destroyed", () => {
          kept.delete(page.id);
          pressed.delete(page.id);
        });
      }
      kept.set(page.id, target);
    },
    canWait: (id: number) => (kept.get(id) ?? null) !== null,
    // The page opened Local Network settings, again where its wait still runs.
    pressed(id: number) {
      pressed.set(id, Date.now());
      if (tasks.running(id)) helper?.show(id);
    },
    sincePressMs: (id: number) => Date.now() - (pressed.get(id) ?? 0),
    // Replaces the page's last wait. False when there's no machine to wait for.
    start(page: Page, onEnd: (reached: boolean) => void) {
      const target = kept.get(page.id) ?? null;
      if (target === null) return false;
      tasks.start(page, () => {
        helper?.show(page.id);
        const stop = probe(target, (reached) => {
          tasks.stop(page.id);
          onEnd(reached);
        });
        return () => {
          stop();
          helper?.closeFor(page.id);
        };
      });
      return true;
    },
    stop: tasks.stop,
    stopAll: tasks.stopAll,
  };
}
