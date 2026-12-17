// Two values split around where they differ: what they share before, each one's own part, and what
// they share after, so the part that's wrong can stand out.
export function splitDifference(a: string, b: string) {
  const [left, right] = [[...a], [...b]];
  const shortest = Math.min(left.length, right.length);
  let start = 0;
  while (start < shortest && left[start] === right[start]) start += 1;
  let end = 0;
  while (end < shortest - start && left[left.length - 1 - end] === right[right.length - 1 - end]) end += 1;
  const part = (whole: ReadonlyArray<string>) => [whole.slice(0, start).join(""), whole.slice(start, whole.length - end).join(""), whole.slice(whole.length - end).join("")] as const;
  return [part(left), part(right)] as const;
}
