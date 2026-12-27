// The most patterns one glob's braces may stand for. Each is matched separately, so past this a glob
// is refused rather than matched slowly.
export const MAX_GLOB_PATTERNS = 32;

// The first group of braces in `glob` that stands for a choice: a `{` with its matching `}` and at
// least one comma between them at its own depth. An unmatched `{`, or a group with one item, such as
// `{x}`, is literal text, as in a shell, and the search goes on past it.
function firstChoice(glob: string) {
  for (let open = glob.indexOf("{"); open >= 0; open = glob.indexOf("{", open + 1)) {
    const commas: number[] = [];
    let depth = 0;
    for (let at = open; at < glob.length; at += 1) {
      const char = glob[at];
      if (char === "{") depth += 1;
      else if (char === "}" && (depth -= 1) === 0) {
        if (commas.length === 0) break;
        const cuts = [open, ...commas, at];
        return { open, close: at, items: cuts.slice(0, -1).map((cut, index) => glob.slice(cut + 1, cuts[index + 1])) };
      } else if (char === "," && depth === 1) commas.push(at);
    }
  }
  return null;
}

// The patterns a glob with braces stands for, as a shell expands them: `src/**/*.{ts,tsx}` is
// `src/**/*.ts` and `src/**/*.tsx`; groups may nest and repeat. Every expansion counts toward
// MAX_GLOB_PATTERNS as it's made, duplicates included, so `{a,a}` repeated, which stands for one
// pattern, is refused before it can take 2^n steps. Null past the cap; duplicates dropped after.
export function expandBraces(glob: string): ReadonlyArray<string> | null {
  const made: string[] = [];
  const expand = (pattern: string): boolean => {
    const choice = firstChoice(pattern);
    if (choice === null) {
      made.push(pattern);
      return made.length <= MAX_GLOB_PATTERNS;
    }
    return choice.items.every((item) => expand(`${pattern.slice(0, choice.open)}${item}${pattern.slice(choice.close + 1)}`));
  };
  return expand(glob) ? [...new Set(made)] : null;
}
