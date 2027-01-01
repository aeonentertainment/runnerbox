// A short look at the machines announced now, for main's own use: a saved machine whose name
// stopped resolving may be announcing another. Looks that overlap share one browse, which stops
// once no look still waits for it, and a look's answer stands for `freshMs`, so a reconnect loop
// browses at most once in that time.

export type Browse = (onHosts: (hosts: ReadonlyArray<string>) => void) => () => void;
export type Look = (signal: AbortSignal) => Promise<ReadonlyArray<string>>;

const TIMES = { lookMs: 3_000, freshMs: 60_000 };

export function shortLook(browse: Browse, { lookMs, freshMs } = TIMES, now = Date.now): Look {
  let last: { readonly at: number; readonly hosts: ReadonlyArray<string> } | null = null;
  let running: { readonly done: Promise<ReadonlyArray<string>>; readonly stop: () => void; waiting: number } | null = null;

  const begin = () => {
    let hosts: ReadonlyArray<string> = [];
    let stopBrowse = () => {};
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      clearTimeout(timer);
      stopBrowse();
    };
    const done = new Promise<ReadonlyArray<string>>((resolve) => {
      stopBrowse = browse((found) => (hosts = found));
      timer = setTimeout(() => {
        stop();
        last = { at: now(), hosts };
        running = null;
        resolve(hosts);
      }, lookMs);
    });
    return { done, stop, waiting: 0 };
  };

  return (signal) => {
    if (last !== null && now() - last.at < freshMs) return Promise.resolve(last.hosts);
    if (signal.aborted) return Promise.resolve([]);
    const look = running ?? (running = begin());
    look.waiting++;
    return new Promise((resolve) => {
      const leave = () => {
        look.waiting--;
        if (look.waiting === 0 && running === look) {
          look.stop();
          running = null;
        }
        resolve([]);
      };
      signal.addEventListener("abort", leave, { once: true });
      void look.done.then((hosts) => {
        signal.removeEventListener("abort", leave);
        resolve(hosts);
      });
    });
  };
}
