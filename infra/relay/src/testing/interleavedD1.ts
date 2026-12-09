import type { D1Like, D1Statement } from "../store.ts";

// D1 that awaits `before` with each statement's SQL before running it. sqliteD1 answers each
// statement at once, so concurrent requests seldom interleave between one request's statements;
// against D1 each statement is a network call, and they do.
export function interleavedD1(db: D1Like, before: (sql: string) => Promise<void>): D1Like {
  const inner = new WeakMap<D1Statement, D1Statement>();
  const statement = (sql: string, wrapped: D1Statement): D1Statement => {
    const made: D1Statement = {
      bind: (...values) => statement(sql, wrapped.bind(...values)),
      first: async <T>() => {
        await before(sql);
        return wrapped.first<T>();
      },
      run: async () => {
        await before(sql);
        return wrapped.run();
      },
      all: async <T>() => {
        await before(sql);
        return wrapped.all<T>();
      },
    };
    inner.set(made, wrapped);
    return made;
  };
  return {
    prepare: (sql) => statement(sql, db.prepare(sql)),
    batch: async (statements) => {
      await before("BATCH");
      return db.batch(statements.map((each) => inner.get(each) ?? each));
    },
  };
}

const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

// For a race between `parties` concurrent links: once `racing()`, each statement that reads the
// links table is held until `parties` are, then all run together, and every other statement waits a
// turn. Whatever a link checks before it claims, all of them check first, so a check-then-claim
// shows every time; yielding alone caught one in about three runs of four. A round with fewer
// parties, such as the refused links' follow-up reads, runs after `idleMs` with no new arrival.
export function racingD1(db: D1Like, parties: number, racing: () => boolean, idleMs = 50): D1Like {
  let held: Array<() => void> = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const release = () => {
    clearTimeout(timer);
    const go = held;
    held = [];
    for (const each of go) each();
  };
  return interleavedD1(db, (sql) => {
    if (!racing() || !/\bFROM links\b/.test(sql)) return turn();
    return new Promise<void>((resolve) => {
      held.push(resolve);
      clearTimeout(timer);
      if (held.length >= parties) release();
      else timer = setTimeout(release, idleMs);
    });
  });
}
