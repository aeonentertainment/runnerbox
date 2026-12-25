import type { Cell, Screen } from "./terminal.ts";

// Draws screens shown one after another as an SVG that plays once and rests on the last. Without
// animation, as a still or with reduced motion, it shows only the last, so it reads either way.

export type Frame = { ms: number; screen: Screen };
export type Theme = { background: string; text: string };

const FONT_PX = 14;
// A monospace character's width, as a share of the font size, and the line's height.
const CHAR_EM = 0.6;
const LINE_PX = 20;
const PAD_PX = 20;

const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

// A line's runs of equally styled characters, as tspans.
function line(cells: readonly Cell[], y: number) {
  const runs: { text: string; style: string }[] = [];
  for (const cell of cells) {
    const style = cell.bold ? "b" : cell.dim ? "d" : "";
    const last = runs.at(-1);
    if (last && last.style === style) last.text += cell.char;
    else runs.push({ text: cell.char, style });
  }
  const spans = runs.map(({ text, style }) => (style ? `<tspan class="${style}">${escape(text)}</tspan>` : escape(text))).join("");
  return `<text x="${PAD_PX}" y="${y}">${spans}</text>`;
}

export function renderSvg(frames: readonly Frame[], columns: number, theme: Theme, title: string) {
  const rows = Math.max(...frames.map((frame) => frame.screen.length));
  const width = Math.ceil(columns * FONT_PX * CHAR_EM + 2 * PAD_PX);
  const height = rows * LINE_PX + 2 * PAD_PX;
  const end = frames.at(-1)!.ms;

  const groups = frames.map((frame, index) => {
    const lines = frame.screen.map((cells, row) => line(cells, PAD_PX + (row + 1) * LINE_PX - 5)).join("");
    return `<g class="${index === frames.length - 1 ? "last" : `f${index}`}">${lines}</g>`;
  });
  const timing = frames
    .slice(0, -1)
    .map((frame, index) => `.f${index}{animation:on ${frames[index + 1]!.ms - frame.ms}ms ${frame.ms}ms}`)
    .join("");

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escape(title)}">
<title>${escape(title)}</title>
<style>
text{font:${FONT_PX}px ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace;fill:${theme.text};white-space:pre}
.b{font-weight:700}.d{opacity:.55}
g{visibility:hidden}
.last{visibility:visible;animation:off ${end}ms}
@keyframes on{0%,100%{visibility:visible}}
@keyframes off{0%,100%{visibility:hidden}}
${timing}
@media (prefers-reduced-motion:reduce){g{animation:none!important}}
</style>
<rect width="100%" height="100%" fill="${theme.background}"/>
${groups.join("\n")}
</svg>
`;
}
