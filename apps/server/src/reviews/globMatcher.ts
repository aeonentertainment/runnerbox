// Path globs matched without backtracking: every place the pattern could be is followed at once,
// one character of the path at a time, so a match takes at most the pattern's length times the
// path's. Patterns come from whoever can push to a branch, and paths from a pull request's author,
// and a backtracking regular expression for `*a*a*a…b` can hold the server's one thread for
// minutes. Each syntax compiles its patterns to steps; characters are UTF-16 code units, as in a
// regular expression without the `u` flag.

// `one` is any character but a slash, `star` any number of them, `any` any number of any
// characters, and `dirs` nothing or anything that ends in a slash, as a leading `**/`.
export type GlobStep = { readonly kind: "text"; readonly text: string } | { readonly kind: "one" | "star" | "any" | "dirs" };

// What matching may still spend, in places followed for a character, shared by the matchers given
// it. Once it's spent they answer false at once, so whoever gave it checks `left` before trusting one.
export type GlobBudget = { left: number };

const ONE = -1;
const STAR = -2;
const ANY = -3;
const DIRS = -4;
const DONE = -5;
// What `dirs` is after its first character: it takes any, and past a slash may end.
const IN_DIRS = -6;
const SLASH = 47;
const CODES = { one: ONE, star: STAR, any: ANY, dirs: DIRS } as const;

// Whether a path matches `steps` whole, or, with `coversInside`, up to a slash: a match on a
// directory covers everything inside it.
export function globMatcher(steps: ReadonlyArray<GlobStep>, options: { readonly coversInside: boolean; readonly budget?: GlobBudget }) {
  const codes = steps.flatMap((step) => (step.kind === "text" ? Array.from({ length: step.text.length }, (_, at) => step.text.charCodeAt(at)) : step.kind === "dirs" ? [DIRS, IN_DIRS] : [CODES[step.kind]]));
  const program = Int32Array.of(...codes, DONE);
  // The places the pattern is at before a character and after it, and for each place the last
  // character it was added for, so it's added once.
  let current = new Int32Array(program.length);
  let next = new Int32Array(program.length);
  const added = new Float64Array(program.length).fill(-1);
  let size = 0;
  let reached = false;
  let tick = 0;

  // A place, and those past it that need no character: past a `*` or `**`, and past or into a `**/`.
  const add = (from: number) => {
    for (let place = from; added[place] !== tick; place += 1) {
      added[place] = tick;
      next[size++] = place;
      const code = program[place] ?? DONE;
      if (code === DONE) reached = true;
      if (code === DIRS) add(place + 2);
      else if (code !== STAR && code !== ANY) return;
    }
  };
  // Makes the places added the current ones, and returns how many there are.
  const advance = () => {
    [current, next] = [next, current];
    const count = size;
    size = 0;
    reached = false;
    tick += 1;
    return count;
  };

  return (path: string) => {
    const budget = options.budget;
    if (budget !== undefined && budget.left <= 0) return false;
    advance();
    add(0);
    for (let at = 0; ; at += 1) {
      const done = reached;
      const count = advance();
      const char = path.charCodeAt(at);
      if (done && (at === path.length || (options.coversInside && char === SLASH))) return true;
      if (at === path.length || count === 0) return false;
      if (budget !== undefined && (budget.left -= count) <= 0) return false;
      for (let index = 0; index < count; index += 1) {
        const place = current[index] ?? 0;
        const code = program[place] ?? DONE;
        if (code >= 0 ? code === char : code === ONE && char !== SLASH) add(place + 1);
        else if ((code === STAR && char !== SLASH) || code === ANY || code === IN_DIRS) add(place);
        if (code === IN_DIRS && char === SLASH) add(place + 1);
      }
    }
  };
}
