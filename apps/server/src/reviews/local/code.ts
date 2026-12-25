import type { ToolSpec } from "../../threads/provider/local/chat.ts";
import { MAX_READ_LINES, readLines, searchLines } from "../gitObjects.ts";
import { MIN_QUOTE_CHARS, QUOTE_NEAR_LINES, READ_LINES, SEARCH_MATCHES, TOOL_RESULT_CHARS } from "./prompts.ts";

// The head commit's code as a local review reads it, in process, from the bare repository the
// review fetched: numbered lines, the two tools a model may call, and the check that a line it
// quotes is really there. Quotes are checked against the same bytes the model read.

export type Code = { readonly dir: string; readonly commit: string; readonly changed: ReadonlyArray<string> };

// Models write paths as `a/src/file.ts`, `src/file.ts:194`, `src/file.ts#L194`,
// `src/file.ts:someFunction` or a file's tail; each is taken as the changed file it names when there
// is one, whatever follows the name, and `preferred`, the file being read, when it's one of several
// it could be. Otherwise only a line number at the end is taken off, so a name such as `copy(2).ts`
// stays whole.
const LINE_SUFFIX = /(?::L?\d+(?:-L?\d+)?|#L\d+(?:-L?\d+)?)$/;
const names = (name: string, path: string) => path === name || (path.startsWith(name) && /^[:#\s]/.test(path.slice(name.length)));
const tails = (path: string) => path.split("/").map((_, at, parts) => parts.slice(at).join("/"));
export const pathIn = (changed: ReadonlyArray<string>, written: string, preferred?: string) => {
  const trimmed = written.trim();
  if (changed.includes(trimmed)) return trimmed;
  const path = trimmed.replace(/^[ab]\//, "").replace(/^\/+/, "");
  const whole = changed.filter((each) => names(each, path));
  const fits = whole.length > 0 ? whole : changed.filter((each) => tails(each).some((tail) => names(tail, path)));
  return (preferred !== undefined && fits.includes(preferred) ? preferred : fits[0]) ?? path.replace(LINE_SUFFIX, "");
};

const cut = (text: string) => (text.length > TOOL_RESULT_CHARS ? `${text.slice(0, TOOL_RESULT_CHARS)}\n[cut at ${TOOL_RESULT_CHARS} characters]` : text);
export const squash = (text: string) => text.replace(/\s+/g, " ").trim();
// A quote as the model copied it from numbered lines, "194\tcode" or "194: code", less the numbers.
export const withoutNumbers = (quote: string) => quote.replace(/^\s*\d+(?:\t|:\s|\|\s?)/gm, "");
// A plain string, searched for as written.
const literal = (text: string) => text.replace(/[.[\]()*+?{}|^$\\]/g, "\\$&");

export const TOOLS: ReadonlyArray<ToolSpec> = [
  {
    name: "read_file",
    description: "Read lines of a file at the head commit, numbered.",
    parameters: { type: "object", properties: { path: { type: "string" }, startLine: { type: "integer" }, endLine: { type: "integer" } }, required: ["path"] },
  },
  {
    name: "search_code",
    description: "Find an exact piece of text in the repository at the head commit, such as a function's name.",
    parameters: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
  },
];

const numberOf = (value: unknown) => (typeof value === "number" && Number.isInteger(value) ? value : undefined);

export function codeOf(code: Code) {
  // `path` exactly as git has it: the server's own reads never guess.
  const read = async (path: string, from: number, to: number, signal: AbortSignal) => {
    const found = await readLines(code.dir, code.commit, path, from, Math.min(to, from + MAX_READ_LINES - 1), signal);
    return found.ok ? found.value : null;
  };
  // Lines `from` to `to`, each after its number and a tab, or null when the file can't be read as text.
  const numbered = async (path: string, from: number, to: number, signal: AbortSignal) => {
    const found = await read(path, Math.max(1, from), to, signal);
    return found === null ? null : found.lines.map((each) => `${each.line}\t${each.text}`).join("\n");
  };
  // The whole file, or null when it isn't there or isn't text.
  const whole = async (path: string, signal: AbortSignal) => {
    const lines: Array<string> = [];
    for (let from = 1; ; from += MAX_READ_LINES) {
      const found = await read(path, from, from + MAX_READ_LINES - 1, signal);
      if (found === null) return from === 1 ? null : lines.join("\n");
      lines.push(...found.lines.map((each) => each.text));
      if (found.to >= found.total) return lines.join("\n");
    }
  };
  // How many lines the file has, or null when it isn't there or isn't text.
  const lineCount = async (path: string, signal: AbortSignal) => (await read(path, 1, 1, signal))?.total ?? null;
  // Whether `quote`, spaces squashed and any line numbers it copied from what it read taken off, is
  // in the file within QUOTE_NEAR_LINES of `line`.
  // Numbers copied with only a space after them, "194 code", are taken off only when that's what
  // makes the quote match, since a line of code can start with a number and a space.
  const quoted = async (path: string, line: number, quote: string, signal: AbortSignal) => {
    const bare = withoutNumbers(quote);
    const wanted = [bare, bare.replace(/^\s*\d+ /gm, "")].map(squash).filter((each) => each.length >= MIN_QUOTE_CHARS);
    if (wanted.length === 0) return false;
    const near = await read(path, Math.max(1, line - QUOTE_NEAR_LINES), line + QUOTE_NEAR_LINES, signal);
    const shown = near === null ? "" : squash(near.lines.map((each) => each.text).join(" "));
    return near !== null && wanted.some((each) => shown.includes(each));
  };
  // A tool call's answer, as text the model reads. Anything wrong is said, never thrown.
  const call = async (name: string, input: Record<string, unknown>, signal: AbortSignal) => {
    if (name === "read_file" && typeof input.path === "string") {
      const from = Math.max(1, numberOf(input.startLine) ?? 1);
      const found = await readLines(code.dir, code.commit, pathIn(code.changed, input.path), from, numberOf(input.endLine) ?? from + READ_LINES - 1, signal);
      if (!found.ok) return found.why;
      return `${cut(found.value.lines.map((each) => `${each.line}\t${each.text}`).join("\n"))}\n(${found.value.total} lines in all)`;
    }
    if (name === "search_code" && typeof input.text === "string" && input.text.trim() !== "") {
      const found = await searchLines(code.dir, code.commit, literal(input.text), {}, signal);
      if (!found.ok) return found.why;
      if (found.value.matches.length === 0) return "No match.";
      return cut(found.value.matches.slice(0, SEARCH_MATCHES).map((each) => `${each.path}:${each.line}: ${each.text.slice(0, 220)}`).join("\n"));
    }
    return `No such tool, or its arguments are missing: ${TOOLS.map((tool) => tool.name).join(" and ")} are the tools.`;
  };
  return { read, numbered, whole, lineCount, quoted, call };
}

export type CodeReader = ReturnType<typeof codeOf>;
