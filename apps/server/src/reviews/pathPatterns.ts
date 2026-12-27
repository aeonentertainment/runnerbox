import { globMatcher, type GlobBudget, type GlobStep } from "./globMatcher.ts";

// The owner's ignore patterns, and a brief file's paths, in .gitignore's syntax: `*` and `?` stay
// within a path segment, `**` crosses them, a pattern with no inner slash matches at any depth, a
// leading slash anchors it to the root, and a match on a directory covers everything inside it.

const trimmed = (pattern: string) => pattern.trim().replace(/\/+$/, "");

function steps(pattern: string): ReadonlyArray<GlobStep> {
  const kept = trimmed(pattern);
  const anchored = kept.startsWith("/") || kept.slice(0, -1).includes("/");
  const body = kept
    .replace(/^\//, "")
    .split(/(\*\*\/|\/\*\*$|\*\*|\*|\?)/)
    .flatMap((part): ReadonlyArray<GlobStep> => {
      if (part === "**/") return [{ kind: "dirs" }];
      if (part === "/**") return [{ kind: "text", text: "/" }, { kind: "any" }];
      if (part === "**") return [{ kind: "any" }];
      if (part === "*") return [{ kind: "star" }];
      if (part === "?") return [{ kind: "one" }];
      return [{ kind: "text", text: part }];
    });
  return anchored ? body : [{ kind: "dirs" }, ...body];
}

// With a budget, a false answer is only to be trusted while the budget has some left.
export function matchesAny(patterns: ReadonlyArray<string>, budget?: GlobBudget) {
  const matchers = patterns.filter((pattern) => trimmed(pattern) !== "").map((pattern) => globMatcher(steps(pattern), { coversInside: true, ...(budget === undefined ? {} : { budget }) }));
  return (path: string) => matchers.some((matches) => matches(path));
}
