import { stripControlCharacters } from "./format-report.ts";
import { markdownCell, markdownTable } from "./markdown-table.ts";
import type { Overview } from "./report-overview.ts";

// A name as inline code. A backtick inside it would end the code early.
const code = (name: string) => `\`${stripControlCharacters(name).replaceAll("`", "'")}\``;

// The report's verdict and table as Markdown, for pasting into an issue. `repo` and `window` say
// what it covers, as "owner/name" and "the last 7 days".
export function formatOverviewMarkdown({ sentences, header, rows, footer }: Overview, { repo, window }: { repo: string; window: string }) {
  const verdict = sentences.map((sentence) => sentence.map((part) => (typeof part === "string" ? markdownCell(part) : code(part.name))).join(""));
  const capitalized = header.map((word) => word.charAt(0).toUpperCase() + word.slice(1));
  return [
    `**${markdownCell(repo)}**, ${window}, from \`runnerbox report\`.`,
    "",
    ...(verdict.length > 0 ? [verdict.join(" "), ""] : []),
    ...(rows.length > 0 ? [markdownTable(capitalized, rows)] : []),
    ...(footer === null ? [] : ["", markdownCell(footer.charAt(0).toUpperCase() + footer.slice(1))]),
    "",
  ].join("\n");
}
