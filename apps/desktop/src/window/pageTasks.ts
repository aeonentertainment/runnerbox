// The part of a page (Electron's webContents) a task watches, so a task ends with the page.
export interface Page {
  readonly id: number;
  on(event: "did-navigate", listener: () => void): unknown;
  on(event: "render-process-gone", listener: () => void): unknown;
  once(event: "destroyed", listener: () => void): unknown;
}

// One task of a kind per page, such as its browse or its Local Network probe, run in main for the
// page that asked. Starting one stops the page's last. It stops on `stop`, when a new document
// loads (not the app's own in-page routes), the page crashes, the page goes, or `stopAll` at quit.
export function pageTasks() {
  const running = new Map<number, () => void>();
  const watched = new Set<number>();
  const stop = (id: number) => {
    const end = running.get(id);
    running.delete(id);
    end?.();
  };
  return {
    // `begin` starts the task and returns what stops it.
    start(page: Page, begin: () => () => void) {
      stop(page.id);
      running.set(page.id, begin());
      if (watched.has(page.id)) return;
      watched.add(page.id);
      const id = page.id;
      page.on("did-navigate", () => stop(id));
      page.on("render-process-gone", () => stop(id));
      page.once("destroyed", () => {
        stop(id);
        watched.delete(id);
      });
    },
    stop,
    running: (id: number) => running.has(id),
    stopAll() {
      for (const id of [...running.keys()]) stop(id);
    },
  };
}
