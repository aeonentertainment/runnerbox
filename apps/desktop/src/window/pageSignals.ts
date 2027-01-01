import type { Page } from "./pageTasks.ts";

// A signal per page that aborts when the page's document goes: it navigates, crashes or closes.
// Work main does for a page, such as a search for a machine that changed its name, stops with it.
// The page's next ask gets a fresh signal.
export function pageSignals() {
  const live = new Map<number, AbortController>();
  const watched = new Set<number>();
  const end = (id: number) => {
    live.get(id)?.abort();
    live.delete(id);
  };
  return (page: Page): AbortSignal => {
    if (!watched.has(page.id)) {
      watched.add(page.id);
      const id = page.id;
      page.on("did-navigate", () => end(id));
      page.on("render-process-gone", () => end(id));
      page.once("destroyed", () => {
        end(id);
        watched.delete(id);
      });
    }
    const controller = live.get(page.id) ?? new AbortController();
    live.set(page.id, controller);
    return controller.signal;
  };
}
