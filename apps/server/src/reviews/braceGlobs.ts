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
// `src/**/*.ts` and `src/**/*.tsx`; groups may nest and repeat. Null past MAX_GLOB_PATTERNS.
export function expandBraces(glob: string): ReadonlyArray<string> | null {
  const choice = firstChoice(glob);
  if (choice === null) return [glob];
  const patterns = new Set<string>();
  for (const item of choice.items) {
    const expanded = expandBraces(`${glob.slice(0, choice.open)}${item}${glob.slice(choice.close + 1)}`);
    if (expanded === null) return null;
    for (const pattern of expanded) patterns.add(pattern);
    if (patterns.size > MAX_GLOB_PATTERNS) return null;
  }
  return [...patterns];
}
