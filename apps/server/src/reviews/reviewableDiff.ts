import { fileParts, firstHunk, pathOf } from "./diffPaths.ts";

// Lockfiles and generated files: a reviewer can't judge them line by line, and one dependency bump
// would crowd out the change itself.
const NOT_REVIEWED = /(^|\/)(pnpm-lock\.yaml|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|bun\.lockb?|Cargo\.lock|go\.sum|composer\.lock|Gemfile\.lock|poetry\.lock|uv\.lock|Podfile\.lock|flake\.lock)$|\.min\.(js|css)$|\.map$|\.snap$/;

// A pull request's diff as the reviewer gets it: each lockfile, generated file, or file the owner's
// patterns ignore replaced by its `diff --git` line, as git wrote it, and a line saying it isn't
// shown. `changedLines` counts the added and removed lines that are left.
export function reviewableDiff(diff: string, ignored: (path: string) => boolean = () => false) {
  let changedLines = 0;
  const parts = fileParts(diff).map((part) => {
    const path = pathOf(part);
    const first = `${part.split("\n", 1)[0]}\n`;
    if (path !== undefined && NOT_REVIEWED.test(path)) return `${first}(a lockfile or generated file, not shown)\n`;
    if (path !== undefined && ignored(path)) return `${first}(left out by the owner's ignore patterns, not shown)\n`;
    // Only lines inside hunks count, so the `---` and `+++` lines naming the file don't.
    const hunks = firstHunk(part);
    if (hunks !== -1) changedLines += part.slice(hunks).split("\n").filter((line) => line.startsWith("+") || line.startsWith("-")).length;
    return part;
  });
  return { diff: parts.join(""), changedLines };
}
