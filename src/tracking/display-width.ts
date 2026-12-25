// Two columns for East Asian wide characters and emoji, none for marks that combine with the
// character before, one for the rest. Close enough to what terminals do for job names.
const WIDE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u{3000}-\u{303F}\u{FF01}-\u{FF60}\u{FFE0}-\u{FFE6}\p{Emoji_Presentation}]/u;

export const charWidth = (char: string) => (/\p{M}/u.test(char) ? 0 : WIDE.test(char) ? 2 : 1);

export const displayWidth = (text: string) => [...text].reduce((sum, char) => sum + charWidth(char), 0);

// The longest start of `chars` that fits in `width` columns.
function fit(chars: readonly string[], width: number) {
  let used = 0;
  let count = 0;
  while (count < chars.length && used + charWidth(chars[count]!) <= width) used += charWidth(chars[count++]!);
  return chars.slice(0, count).join("");
}

// Keeps both ends of a long name, which tell most similar ones apart, such as matrix jobs.
export function truncateMiddle(text: string, width: number) {
  if (displayWidth(text) <= width) return text;
  const chars = [...text];
  const head = fit(chars, Math.ceil((width - 1) / 2));
  const tail = [...fit(chars.toReversed(), width - 1 - displayWidth(head))].toReversed().join("");
  return `${head}…${tail}`;
}

// Fits a column's names to `width`. Names that would be cut to the same text keep the part where
// they differ instead of their ends, and then, if any still read alike, only that part.
export function fitColumn(names: readonly string[], width: number) {
  let fitted = names.map((name) => truncateMiddle(name, width));
  for (const keepHead of [true, false]) {
    const alike = alikeIndices(names, fitted);
    if (alike.size === 0) break;
    fitted = fitted.map((cut, index) => {
      if (!alike.has(index)) return cut;
      const chars = [...names[index]!];
      const differs = Math.min(...names.filter((other, at) => at !== index && fitted[at] === cut && other !== names[index]).map((other) => firstDifference(chars, [...other])));
      return around(chars, differs, width, keepHead);
    });
  }
  return fitted;
}

// Rows whose cut text matches another row's while their names differ.
function alikeIndices(names: readonly string[], fitted: readonly string[]) {
  const alike = new Set<number>();
  for (const indices of Map.groupBy(fitted.keys(), (index) => fitted[index]!).values()) {
    if (new Set(indices.map((index) => names[index])).size > 1) for (const index of indices) alike.add(index);
  }
  return alike;
}

function firstDifference(a: readonly string[], b: readonly string[]) {
  let index = 0;
  while (index < a.length && a[index] === b[index]) index++;
  return index;
}

// A third of the start, or none, then the text from `at`, where it differs, cut with … where it skips.
function around(chars: readonly string[], at: number, width: number, keepHead: boolean) {
  const head = keepHead ? fit(chars, Math.floor((width - 2) / 3)) : "";
  const from = Math.max([...head].length, at);
  const rest = chars.slice(from);
  const room = width - displayWidth(head) - 1;
  if (displayWidth(rest.join("")) <= room) return `${head}…${rest.join("")}`;
  return `${head}…${fit(rest, room - 1)}…`;
}
