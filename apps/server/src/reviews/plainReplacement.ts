import { BLANK } from "./reviewComment.ts";

const MAX_LINES = 20;
// Anything that prints as nothing or reorders what's around it, such as a zero-width or bidirectional
// character, and every control character but a tab and a line's end. `BLANK` is the rest that look empty.
const UNSEEN = /[\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}]|(?![\t\n])\p{Cc}/u;

// A reviewer's replacement lines, when what a reader sees is all there is to copy. The reviewer reads
// code a stranger may have written, so a replacement could hide something in characters that don't
// show; one that does is left out, as is an empty or overlong one, and the finding is kept without it.
export function plainReplacement(text: string | null | undefined) {
  const lines = (text ?? "").replaceAll("\r\n", "\n").replace(/\n+$/, "");
  if (lines.trim() === "" || lines.split("\n").length > MAX_LINES || UNSEEN.test(lines) || lines.search(BLANK) !== -1) return undefined;
  return lines;
}
