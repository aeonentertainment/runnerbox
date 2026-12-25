import { stripControlCharacters } from "./format-report.ts";

// Pipes and newlines in a name would break the table.
export const markdownCell = (text: string) => stripControlCharacters(text).replaceAll("|", "\\|");

export function markdownTable(header: readonly string[], rows: readonly (readonly string[])[]) {
  if (rows.length === 0) return "None recorded.";
  return [header, header.map(() => "---"), ...rows].map((row) => `| ${row.map(markdownCell).join(" | ")} |`).join("\n");
}
