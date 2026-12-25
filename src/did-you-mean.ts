// The candidate a mistyped name most likely meant, or null when none is close: two edits apart at
// most (one for names of four letters or fewer), or the start of exactly one.

// Edits, swapping two neighbours counted as one, between two lower-cased names.
function distance(a: string, b: string) {
  const rows = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let best = Math.min(rows[i - 1]![j]! + 1, rows[i]![j - 1]! + 1, rows[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) best = Math.min(best, rows[i - 2]![j - 2]! + 1);
      rows[i]![j] = best;
    }
  }
  return rows[a.length]![b.length]!;
}

export function closest(input: string, candidates: readonly string[]) {
  const typed = input.toLowerCase();
  const starting = candidates.filter((candidate) => typed.length >= 3 && candidate.toLowerCase().startsWith(typed));
  if (starting.length === 1) return starting[0]!;
  const ranked = candidates.map((candidate) => ({ candidate, edits: distance(typed, candidate.toLowerCase()) })).toSorted((a, b) => a.edits - b.edits);
  const [best] = ranked;
  return best && best.edits <= (typed.length <= 4 ? 1 : 2) ? best.candidate : null;
}
