// Plays what a CLI wrote into a screen, as a terminal would, for the README's recording. It knows
// only what `report` writes: text, newlines, \r, erase to the end of the line (ESC [K), and bold
// and dim (ESC [1m, [2m, [22m).

export type Cell = { char: string; bold: boolean; dim: boolean };
export type Screen = Cell[][];

export function createTerminal() {
  const lines: Screen = [[]];
  let row = 0;
  let column = 0;
  let bold = false;
  let dim = false;

  const write = (text: string) => {
    for (let at = 0; at < text.length; at++) {
      const char = text[at]!;
      if (char === "\x1b") {
        const sequence = /^\x1b\[([0-9;]*)([A-Za-z])/.exec(text.slice(at));
        if (!sequence) continue;
        at += sequence[0].length - 1;
        const [, codes = "", command] = sequence;
        if (command === "K") lines[row]!.length = column;
        if (command === "m") {
          for (const code of codes.split(";").map(Number)) {
            if (code === 1) bold = true;
            if (code === 2) dim = true;
            if (code === 22 || code === 0) bold = dim = false;
          }
        }
      } else if (char === "\r") {
        column = 0;
      } else if (char === "\n") {
        row++;
        column = 0;
        lines[row] ??= [];
      } else {
        lines[row]![column++] = { char, bold, dim };
      }
    }
  };

  // The screen as it is now, without the empty line a final newline leaves.
  const screen = (): Screen => {
    const copy = lines.map((line) => [...line]);
    while (copy.length > 1 && copy.at(-1)!.length === 0) copy.pop();
    return copy;
  };
  return { write, screen };
}
