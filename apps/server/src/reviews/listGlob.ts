import { globMatcher, type GlobBudget, type GlobStep } from "./globMatcher.ts";

// A list_files glob, as its tool describes it: `**`, with or without a slash after it, crosses
// directories, `*` and `?` stay inside one name, and everything else is literal, matched against the
// whole path from the repository's root. It reads as the regular expression it replaces did
// (globMatcher.test.ts), but through globMatcher, which never backtracks, within `budget`.
export function listGlob(glob: string, budget?: GlobBudget) {
  const steps = glob.split(/(\*\*\/?|\*|\?)/).map((part): GlobStep => (part.startsWith("**") ? { kind: "any" } : part === "*" ? { kind: "star" } : part === "?" ? { kind: "one" } : { kind: "text", text: part }));
  return globMatcher(steps, { coversInside: false, ...(budget === undefined ? {} : { budget }) });
}
